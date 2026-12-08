# Third-party notices and provenance

This documentation baseline does not vendor upstream source code or ship media binaries. The following are intended integration candidates, not an audited dependency manifest. Before import, record the exact commit, license files, copyright notices, modifications and redistribution obligations.

| Candidate | Reference | Audit focus |
| --- | --- | --- |
| T3 Code | https://github.com/pingdotgg/t3code | MIT reported; branding and notices |
| OpenFilm | https://github.com/openfilm/openfilm | MIT reported; runtime/plugin dependencies |
| UI SDK | https://github.com/vercel-labs/ui | Apache-2.0 reported; notices and exact pin |
| FFmpeg | https://ffmpeg.org/legal.html | Build-specific LGPL/GPL and codec implications |
| Inter | https://rsms.me/inter/ | Wordmark outlines; font licensing if bundling fonts |

Kator's own MIT license is separate from upstream obligations. For each pinned dependency, record source and binary redistribution terms, required notices, license texts, modifications, patent or attribution requirements where applicable, and the actual shipped configuration. FFmpeg's build flags, optional codecs and packaging require specific review. Do not treat this table as a complete software bill of materials.

No upstream license is certified here. Preserve applicable notices and obtain review before shipping. Brand rights and ownership of the approved reference require separate review before public distribution.
