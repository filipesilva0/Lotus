# Work mode coding bench

30 real coding jobs, given to Lotus's **Work mode** the way a user would, with a real local model.
After each job, **hidden checks** the model never sees decide whether the job was really done.
The scores go on a scoreboard (`SCOREBOARD.md`) that every later Work mode release must beat.

## What is in it

| Kind | Jobs | Examples |
|---|---|---|
| Bug fixes | 1–11 | wrong cart total, wrong month, CSV with quoted commas, failing `npm test`, failing `python -m unittest` |
| Features in small apps | 12–18 | bank transfers, Markdown links, router parameters, Kelvin in a CLI, undo/redo |
| Web games | 19–22 | Snake from scratch, noughts-and-crosses winner, memory cards, Breakout bounce |
| Changes across files | 23–27 | rename a function and its file, one tax-rate setting, log levels, a new field, discount codes |
| New small apps | 28–30 | a notes web API, a CSV summary script, a sign-up page |

14 JavaScript, 10 Python, 6 HTML/JavaScript; small, medium and large jobs.

Each job is a folder in `jobs/`:

- `job.json`: the request in plain words (as a user would type it), its kind, language and size
- `start/`: the project the model gets (copied into a throwaway folder and attached to the Work item)
- `check.mjs`: the hidden checks, run after the model finishes
- `solution/`: a reference answer, used only to prove the checks are fair

## Running it

Needs Node 22+, Ollama (or a llama.cpp / LM Studio server) and, for the 10 Python jobs, Python 3.

```
node bench/coding/run.mjs --list                                   # models Ollama has
node bench/coding/run.mjs --model qwen3:8b --lotusd path\to\lotusd.exe --label 0.46.0 --save
node bench/coding/run.mjs --model qwen3:4b --model qwen3-coder:30b --save   # several in a row
node bench/coding/run.mjs --model qwen3:8b --only 1,19,28                    # a few jobs

# Lotus's own engine (what users get by default): models by their Models-page id
node bench/coding/run.mjs --builtin "C:\Users\you\Documents\Lotus Studio" --model qwen3.5-9b --save
```

With `--builtin`, each throwaway Lotus core borrows the real `Engines` and `Models` folders (linked, never
deleted) and sizes the context to free video memory, as the app does. A model not yet downloaded is
downloaded into that Lotus Studio folder first, so it also appears in the app. Close the Lotus app
while the bench runs, so the test has the graphics card to itself.

Each job gets a fresh Lotus core with a throwaway data folder, so your real Lotus data is not touched.
It runs like Work mode does today: the same system prompt, the job's folder attached (so from 0.48 Work
switches to coding mode, as it does for a user with a code project), the same
context window Work sends (4096 unless `--ctx` says otherwise), Think off unless `--think` says otherwise.
Approvals and plan checks are answered "go ahead"; questions are answered "decide yourself and finish".

Results go to `bench/coding/results/` (a `.md` report and a `.json` per model). `--save` adds the run
to `scoreboard.json` and rewrites `SCOREBOARD.md`, and says whether it beats the best so far.

## Scores

- **Solved**: every hidden check of a job passed. The headline number is solved jobs out of 30.
- **Score**: the share of a job's checks that passed, averaged over all jobs (partial credit).
- The report also counts time-outs, jobs where the model changed no file, and jobs where it wrote
  files into Work's own folder instead of the project.

Compare runs only within a size class (small ~4B, medium ~8-14B, large 20B+), on the same engine, and with the same jobs.

## Checking the bench itself

```
node bench/coding/self-test.mjs                                    # start fails, answer passes, per job
node bench/coding/run.mjs --fake perfect --min-solved 30           # Work mode end to end, scripted model
```

The scripted "perfect" model writes each reference answer through Work mode's own tools, and deletes
the file job 23 renames with coding mode's files.delete (0.48), so it solves all 30.
CI runs both on every pull request.

## Adding a job

Copy a job folder, change it, and run the self-test. Keep the request in plain words, test behaviour
rather than exact code, and make every check fail on the starting files or protect something that
must keep working. Adding or changing jobs makes old scores incomparable: start a new scoreboard
section (or re-run the baseline) when you do.
