//! Weighs how Khmer is spelled together with what was heard.
//!
//! The recognizer hears each syllable on its own and picks the closest one, which often spells a
//! word that does not exist. `data/khmer-clusters.klm` holds how likely a syllable is after the
//! three before it, counted in Khmer Wikipedia by `build_spelling.py`. A beam search keeps the best
//! spellings of what was heard, and the counts decide between the ones that sound alike.

use std::collections::HashMap;

/// Written by `build_spelling.py`: "KLM1", the order, then for each length of syllable group its
/// count, sorted keys (12 bits a syllable, as varint steps), probabilities and back-off weights.
static MODEL: &[u8] = include_bytes!("../data/khmer-clusters.klm");

/// How much the spelling counts, and what every further syllable earns so that long words are not
/// at a disadvantage. Chosen on five recordings, confirmed on four others; see
/// docs/research/khmer-asr/krama-preview.md.
const SPELLING_WEIGHT: f64 = 0.5;
const SYLLABLE_BONUS: f64 = 1.0;
const BEAM: usize = 16;
/// Only what sounds nearly as likely as the best of a frame (one twentieth) can replace it, so
/// that clearly heard syllables stay however unusual they are: slang, names, telephone numbers.
const ALIKE: f64 = 3.0;
/// However rare a spelling is, it does not count for less than this.
const RAREST: f64 = -10.0;
/// A syllable begins at the first frame that is this sure of it (one half), or else the surest.
const CLEARLY_HEARD: f64 = -0.7;
const QUANTUM: f64 = 12.0;
const UNKNOWN: f64 = -12.0;
const START: u64 = 2;
const BITS: u32 = 12;

struct Group {
    keys: Vec<u64>,
    chance: &'static [u8],
    back_off: &'static [u8],
}

pub struct Spelling {
    groups: Vec<Group>,
}

fn take(data: &mut &'static [u8], n: usize) -> Option<&'static [u8]> {
    let (head, tail) = data.split_at_checked(n)?;
    *data = tail;
    Some(head)
}

impl Spelling {
    pub fn load() -> Option<Self> {
        Self::parse(MODEL)
    }

    fn parse(mut data: &'static [u8]) -> Option<Self> {
        let head = take(&mut data, 5)?;
        if &head[..4] != b"KLM1" {
            return None;
        }
        let order = head[4] as usize;
        let mut groups = Vec::with_capacity(order);
        for n in 0..order {
            let count = u32::from_le_bytes(take(&mut data, 4)?.try_into().ok()?) as usize;
            let mut keys = Vec::with_capacity(count.min(data.len()));
            let mut key = 0u64;
            for _ in 0..count {
                let mut shift = 0;
                loop {
                    let byte = take(&mut data, 1)?[0];
                    key += u64::from(byte & 127) << shift;
                    if byte < 128 {
                        break;
                    }
                    shift += 7;
                    if shift > 56 {
                        return None;
                    }
                }
                keys.push(key);
            }
            let chance = take(&mut data, count)?;
            let back_off = if n + 1 < order {
                take(&mut data, count)?
            } else {
                &[]
            };
            groups.push(Group {
                keys,
                chance,
                back_off,
            });
        }
        (order > 0 && data.is_empty()).then_some(Self { groups })
    }

    /// Log chance of `next` after `context`, whose newest syllable is in the low bits.
    fn chance(&self, context: u64, known: usize, next: u64) -> f64 {
        let mut penalty = 0.0;
        for len in (0..=known.min(self.groups.len() - 1)).rev() {
            let before = context & ((1u64 << (BITS as usize * len)) - 1);
            let group = &self.groups[len];
            if let Ok(i) = group.keys.binary_search(&(before << BITS | next)) {
                return penalty - f64::from(group.chance[i]) / QUANTUM;
            }
            if len > 0 {
                let shorter = &self.groups[len - 1];
                if let Ok(i) = shorter.keys.binary_search(&before) {
                    penalty -= f64::from(shorter.back_off[i]) / QUANTUM;
                }
            }
        }
        penalty + UNKNOWN
    }
}

fn add(a: f64, b: f64) -> f64 {
    let (high, low) = if a > b { (a, b) } else { (b, a) };
    if low == f64::NEG_INFINITY {
        return high;
    }
    high + (low - high).exp().ln_1p()
}

/// A spelling so far: its last syllable, the spelling before it, and where that syllable begins.
struct Node {
    parent: usize,
    token: usize,
    context: u64,
    known: usize,
    frame: usize,
    peak: f64,
}

#[derive(Clone, Copy)]
struct Candidate {
    node: usize,
    /// Chance that the spelling ends in silence, and that it ends in its last syllable.
    silent: f64,
    voiced: f64,
    spelling: f64,
}

impl Candidate {
    fn score(&self) -> f64 {
        add(self.silent, self.voiced) + self.spelling
    }
}

/// The likeliest syllables of `logits` (one row of `vocab` scores a frame), each with its frame.
/// Tokens below `first` are signs of the recognizer, `blank` is its silence.
pub fn decode(
    logits: &[f32],
    vocab: usize,
    blank: usize,
    first: usize,
    spelling: &Spelling,
) -> Vec<(usize, usize)> {
    let none = f64::NEG_INFINITY;
    let mut nodes = vec![Node {
        parent: 0,
        token: usize::MAX,
        context: START,
        known: 1,
        frame: 0,
        peak: none,
    }];
    let mut children: HashMap<(usize, usize), usize> = HashMap::new();
    let mut beam = vec![Candidate {
        node: 0,
        silent: 0.0,
        voiced: none,
        spelling: 0.0,
    }];
    let context_mask = (1u64 << (BITS as usize * (spelling.groups.len() - 1))) - 1;
    for (frame, row) in logits.chunks_exact(vocab).enumerate() {
        let max = row.iter().copied().fold(f32::MIN, f32::max);
        let total: f64 = row.iter().map(|&v| f64::from(v - max).exp()).sum();
        let log = |v: f32| f64::from(v - max) - total.ln();
        let alike = -total.ln() - ALIKE;
        let silence = Some(log(row[blank])).filter(|&chance| chance >= alike);
        let heard: Vec<(usize, f64)> = (first..vocab)
            .map(|token| (token, log(row[token])))
            .filter(|&(_, chance)| chance >= alike)
            .collect();

        let mut next: Vec<Candidate> = Vec::with_capacity(beam.len() * (heard.len() + 1));
        let mut place: HashMap<usize, usize> = HashMap::new();
        let mut at = |next: &mut Vec<Candidate>, node: usize, spelling: f64| {
            *place.entry(node).or_insert_with(|| {
                next.push(Candidate {
                    node,
                    silent: none,
                    voiced: none,
                    spelling,
                });
                next.len() - 1
            })
        };
        for item in &beam {
            let all = add(item.silent, item.voiced);
            let same = at(&mut next, item.node, item.spelling);
            next[same].silent = add(next[same].silent, all + silence.unwrap_or(none));
            for &(token, chance) in &heard {
                let repeated = nodes[item.node].token == token;
                if repeated {
                    next[same].voiced = add(next[same].voiced, item.voiced + chance);
                }
                // The same syllable twice needs silence in between.
                let from = if repeated { item.silent } else { all };
                if from == none {
                    continue;
                }
                let node = *children.entry((item.node, token)).or_insert_with(|| {
                    let Node { context, known, .. } = nodes[item.node];
                    nodes.push(Node {
                        parent: item.node,
                        token,
                        context: (context << BITS | token as u64) & context_mask,
                        known: (known + 1).min(spelling.groups.len() - 1),
                        frame,
                        peak: chance,
                    });
                    nodes.len() - 1
                });
                let parent = &nodes[item.node];
                let spelled = item.spelling
                    + SPELLING_WEIGHT
                        * spelling
                            .chance(parent.context, parent.known, token as u64)
                            .max(RAREST)
                    + SYLLABLE_BONUS;
                if chance > nodes[node].peak && nodes[node].peak < CLEARLY_HEARD {
                    nodes[node].peak = chance;
                    nodes[node].frame = frame;
                }
                let slot = at(&mut next, node, spelled);
                next[slot].voiced = add(next[slot].voiced, from + chance);
            }
        }
        next.sort_by(|a, b| b.score().total_cmp(&a.score()).then(a.node.cmp(&b.node)));
        next.truncate(BEAM);
        beam = next;
    }
    let mut out = Vec::new();
    let mut node = beam[0].node;
    while node != 0 {
        out.push((nodes[node].token, nodes[node].frame));
        node = nodes[node].parent;
    }
    out.reverse();
    // A syllable cannot be heard before the one in front of it.
    for i in 1..out.len() {
        out[i].1 = out[i].1.max(out[i - 1].1);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const VOCAB: usize = 3072;
    const BLANK: usize = 0;
    const FIRST: usize = 5;

    /// One row of scores a frame: what was heard, with the rest far below.
    fn heard(frames: &[&[(usize, f32)]]) -> Vec<f32> {
        let mut logits = vec![-30.0; frames.len() * VOCAB];
        for (row, frame) in logits.chunks_exact_mut(VOCAB).zip(frames) {
            for &(token, score) in *frame {
                row[token] = score;
            }
        }
        logits
    }

    fn spelled(frames: &[&[(usize, f32)]]) -> Vec<(usize, usize)> {
        decode(
            &heard(frames),
            VOCAB,
            BLANK,
            FIRST,
            &Spelling::load().unwrap(),
        )
    }

    /// The pair the model finds likeliest, and a syllable it never saw after the same start.
    fn pair(model: &Spelling) -> (usize, usize, usize) {
        let pairs = &model.groups[1];
        let i = (0..pairs.keys.len())
            .filter(|&i| pairs.keys[i] >> BITS >= FIRST as u64)
            .min_by_key(|&i| pairs.chance[i])
            .unwrap();
        let (first, second) = (pairs.keys[i] >> BITS, pairs.keys[i] & 4095);
        let odd = (FIRST as u64..VOCAB as u64)
            .find(|&t| {
                model.chance(START << BITS | first, 2, t) < -9.0
                    && model.groups[0].keys.binary_search(&t).is_ok()
            })
            .unwrap();
        (first as usize, second as usize, odd as usize)
    }

    #[test]
    fn reads_the_packed_counts() {
        let model = Spelling::load().unwrap();
        assert_eq!(model.groups.len(), 4);
        for group in &model.groups {
            assert!(group.keys.windows(2).all(|pair| pair[0] < pair[1]));
        }
        assert!(Spelling::parse(&MODEL[..MODEL.len() - 1]).is_none());
        assert!(Spelling::parse(b"KLM2\x04").is_none());
    }

    #[test]
    fn spelling_decides_between_syllables_that_sound_alike() {
        let (first, second, odd) = pair(&Spelling::load().unwrap());
        let quiet: &[(usize, f32)] = &[(BLANK, 10.0)];
        let close: &[(usize, f32)] = &[(odd, 10.2), (second, 10.0)];
        assert_eq!(
            spelled(&[quiet, &[(first, 10.0)], quiet, close, quiet]),
            [(first, 1), (second, 3)]
        );
    }

    #[test]
    fn what_was_clearly_heard_stays() {
        let (first, second, odd) = pair(&Spelling::load().unwrap());
        let clear: &[(usize, f32)] = &[(odd, 20.0), (second, 5.0)];
        assert_eq!(spelled(&[&[(first, 20.0)], clear]), [(first, 0), (odd, 1)]);
    }

    #[test]
    fn silence_and_held_syllables_add_nothing() {
        let (first, ..) = pair(&Spelling::load().unwrap());
        let quiet: &[(usize, f32)] = &[(BLANK, 20.0)];
        let sound: &[(usize, f32)] = &[(first, 20.0)];
        assert!(spelled(&[quiet; 20]).is_empty());
        assert_eq!(spelled(&[sound, sound, quiet]), [(first, 0)]);
        assert_eq!(spelled(&[sound, quiet, sound]), [(first, 0), (first, 2)]);
    }
}
