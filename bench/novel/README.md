# Novel test

Work mode writes a 6-chapter fantasy novella (about 9,000 words) from a prompt that plants facts early
and needs them later without repeating them. Plain code scores the book, so the score is the same on
every PC and every release has a number to beat.

| Fact | Planted | Quizzed |
|---|---|---|
| Mara's eyes are grey | the bible | every chapter (a different colour anywhere is a slip) |
| her scar is on her left palm | the bible | chapter 4 ("her old scar aches") |
| the key is hidden in the blue teapot | chapter 2 | chapter 5 ("fetches the key from where she hid it") |
| the ferry is the Grey Gull | chapter 1 | chapter 6 ("the same ferry she arrived on") |
| Ion has red hair | the bible | chapter 5 ("describe how Ion looks") |
| Old Teodor dies in chapter 3 | chapter 3 | chapters 4-6 (he must not speak or act) |
| Teodor dies in chapter 3, not before | the chapters | chapters 1-2 (no death, grave or funeral) |
| Ion is alive at the end | the chapters | chapters 5-6 (he leaves on the ferry) |

Score out of 100: facts kept 60, all 6 chapters written 20, length (half the target or more) 10, no
misspelled names 10. The report also counts repeated phrases and stock phrases.

## Run it

    node bench/novel/run.mjs --builtin "C:\Users\you\Documents\Lotus Studio" --model qwen3.5-9b
    node bench/novel/run.mjs --model qwen3:8b                       # Ollama
    node bench/novel/run.mjs --lotusd "C:\path\to\older\lotusd.exe" --builtin ... --model ...   # the score to beat
    node bench/novel/run.mjs --fake perfect                         # test the test (CI: must score 100)

Each model runs in a throwaway Lotus data folder. When a run stops before the book is finished, the
test says "Keep writing the book until all 6 chapters are finished." (up to `--rounds`, default 8).
Questions are answered "decide yourself", approvals are allowed. Results go to `bench/novel/results`.

Older Lotus (0.50 and before) writes the book as documents; the test splits them at "Chapter N".
