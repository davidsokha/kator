"""Print the fixed tuning (50) and held-out (100) GTZAN clips used by score_beats.py."""

import random

GENRES = "blues classical country disco hiphop jazz metal pop reggae rock".split()

rng = random.Random(20261225)
for genre in GENRES:
    # jazz.00054 is a known unreadable file.
    numbers = [n for n in range(100) if (genre, n) != ("jazz", 54)]
    rng.shuffle(numbers)
    for i, number in enumerate(numbers[:15]):
        print("tune" if i < 5 else "held", genre, f"{number:05d}")
