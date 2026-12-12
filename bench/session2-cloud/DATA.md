# Self-play data used for the evaluation tune (session 2)

Durga's own games only, written by `durga datagen out <file> nodes 2000 seconds <s> seed <x>` (default random
opening plies). The seeds were not written down, so the files cannot be regenerated bit for bit; they are
delivered next to the source zip as `durga-selfplay-gen0-gen1.zip` and belong in `engine/nnue/data/`
(git-ignored). Record format: 32 bytes, see `engine/nnue/train.cpp`.

| File | Engine | Games | Positions | W/D/L (white) | sha256 (first 16) |
|---|---|---|---|---|---|
| g0-1.bin | R2 sources `aff601b` (`durga-head`, sha b25508aff9811585) | 5 582 | 541 059 | 1890/1641/2051 | 524dc711bd29d19e |
| g0-2.bin | same | 5 211 | 505 392 | 1809/1541/1861 | d1a1d0269654a4c9 |
| g0-3.bin | same | 5 285 | 496 840 | 1837/1526/1922 | b0dc29cb610932fc |
| g0-4.bin | same | 3 586 | 338 168 | 1318/1013/1255 | db11e5b45e5b7a7b |
| g0-5.bin | same | 3 603 | 340 627 | 1233/1034/1336 | 9e455ce0fcf7c0f2 |
| g1-1.bin | tuned evaluation v2 + search bundle (`durga-e2`, sha 60817ae090ff26ed) | 8 387 | 796 204 | 2918/2392/3077 | 5fb5555f048db584 |
| g1-2.bin | same | 8 398 | 797 023 | 2914/2382/3102 | 80f0ba415eac075a |

Total: 40 052 games, 3 815 313 positions. Speed in the container: 360 to 530 positions per second per process.

Parameter sets: v2 = fit on g0 (λ 0.5, L2 3e-10); v3 (in the tree) = fit on g0 + g1 (λ 0.5, L2 1e-10).
These files are also a starting set for the first network on the Pi (`docs/PI_TRAINING.md`).
