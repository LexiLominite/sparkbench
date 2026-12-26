# SparkBench study ledger

SparkBench separates controlled benchmark results from smoke qualifications, live operational observations and design reviews. A number on the Studies page is only as strong as the evidence class printed beside it. Historical acceptance proves what passed at that time; it does not silently become proof of current runtime state.

Public study records omit prompts and replies, credentials, private endpoints, host paths, process command lines and raw environment data. Exact public checkpoint revisions, runtime releases, measurements, protocol settings and evidence limitations are retained when they are necessary to interpret a result.

## 3 October 2026 — real harness acceptance

**Evidence class:** real-client acceptance, recorded at the time of the repair.

The question was whether a TensorFold-served EXL3 checkpoint was incompatible with Claude Code. The failure occurred before model generation: a simple OpenAI-style tool probe did not exercise the Anthropic Messages stream, in-conversation system-message shape, fragmented tool JSON, tool-result consumption or disconnect behavior used by the real client. Nine historical coding attempts failed before generation.

The acceptance bar was therefore raised from “one request returned” to a complete coding-agent loop. The repaired route was exercised through the real Claude Code client on LexBook and LexAssist; the clients had to make multiple tool calls, consume tool results, finish streaming, leave an independently checkable artifact and release request admission cleanly. The exact checkpoint was preserved.

This is strong historical integration evidence, but not a present-tense service-health claim. Full-context and full-output stress were outside the acceptance envelope.

## 4 October 2026 — explicit KV-cache reservation

**Evidence class:** read-only inspection of one live vLLM 0.24.0 worker.

The inspected Qwen3.8 27B NVFP4 worker reported about 104.5 GiB of engine allocation. Its launch profile explicitly assigned 82,978,768,158 bytes—about 77.28 GiB—to KV cache. vLLM reported 1,614 cache blocks, about 1.25 million token capacity and roughly 4.775 full 262,144-token requests of theoretical concurrency. The checkpoint files were about 20.4 GiB.

Only about 3.84% of cache blocks were occupied at the sampled moment, but the cache was physically preallocated. The study therefore attributes most of the large footprint to an explicit serving choice, not to the parameter count or an observed leak. No setting, service or worker was changed.

## 8 October 2026 — vLLM 0.31.0 smoke qualification

**Evidence class:** isolated compatibility smoke test, not a benchmark.

The official ARM64 vLLM 0.31.0 image was identified by immutable digest and probed on GB10. Two installed checkpoints—NVIDIA Qwen3.8 27B NVFP4 and a Qwen3.8 27B block-FP8 build—were started sequentially in localhost-only staging containers with offline weights, 2,048-token context, one sequence and an explicit 1 GiB KV cache.

Both loaded, returned the requested arithmetic answer, produced a forced function call with valid JSON arguments and returned HTTP 401 without authentication. Temporary containers were removed. The test did not cover performance, maximum context, vision, concurrent serving, automatic tool choice or a coding harness.

## 8 October 2026 — TensorFold version comparison

**Evidence class:** matched single-pass baseline/candidate comparison.

TensorFold 0.3.6.3 and 0.6.6 used the same cached `Vontra/Qwen3.8-Flash-Next-MLX-4bit-MTP` revision, mounted read-only and offline. Context, parallelism, INT8 KV cache, PLE, MTP depth and confidence, thinking, temperature and seed were matched. Candidate compiler state was isolated.

At 8,120, 32,696, 131,000 and 261,048 input tokens, both versions returned the same correct eight-token answer and token hash. Elapsed times for 0.3.6.3/0.6.6 were 3.43/3.55, 13.81/13.83, 62.96/62.35 and 144.04/138.05 seconds. Each length ran once, so the near-limit difference is an observation rather than a general speed claim.

The matched 192-token LRU coding request behaved differently: 0.3.6.3 finished in 165 tokens and passed five of five functional checks; 0.6.6 reached the output limit inside the implementation and passed one of five. One prompt cannot establish a general quality regression, but it did disprove behavioral equivalence within the tested envelope. The original runtime was restored and the candidate was not promoted.

## 11 October 2026 — TensorFold quantization study

**Evidence class:** controlled local benchmark with a public flat CSV and structured JSON archive.

The full protocol is in [WORKLOADS.md](WORKLOADS.md#11-october-tensorfold-quantization-study), and the headline results are in [quant-study-20261011.csv](quant-study-20261011.csv). The comparison covers coding and chat decode, four simultaneous coding streams, cold prefill at three prompt lengths, long-prompt recall and a tool-call check for two dense 27B builds and two Flash Next builds.

The main interpretation remains deliberately narrow: dense 27B NVFP4 improved prompt processing while MLX 4-bit decoded faster; the Flash Next NVFP4 build trailed the then-live MLX 4-bit server. The Flash pair used different TensorFold versions and is not a pure weight-format experiment. Quality was not scored.

## 12 October 2026 — long-context cache and contention

**Evidence class:** point-in-time operational logs, not a randomized benchmark.

The user-visible dashboard showed about four tokens per second while three long requests were active. Recent logs separated two mostly cached requests from three uncached requests of roughly the same 69k–73k prompt size. The cached cases reused 67.1k of 68.7k and 72.4k of 72.8k prompt tokens, reached first output in 2.57 and 0.63 seconds and reported 58.1 and 46.4 wall-clock tokens per second. The uncached cases reported first output from 53.73 to 112.15 seconds and 3.4–3.6 wall-clock tokens per second.

The displayed rate divided completion tokens by total request latency; it therefore combined queueing, prompt processing and decode. The diagnosis established the role of prefix reuse and concurrent prefill, but not why similar requests alternated between almost complete reuse and zero reuse. No scheduler setting or model was changed. A proper follow-up should hold prompt bytes and request timing fixed while comparing one versus concurrent, cached versus uncached 72k-token requests.

A 15 October follow-up separated a request's own generation rate from the engine's combined token counter. One live two-stream reading showed roughly 55 tok/s per request and about 100 tok/s together. It is useful confirmation that per-request and aggregate speed answer different questions, but it remains one live reading rather than a controlled throughput series.

## 14 October 2026 — measurement control-plane review

**Evidence class:** source/runtime architecture review plus incomplete implementation evidence.

The served Spark Control v2 release was matched byte for byte against its owning source checkout for 84 backend/package files, and the deployed JavaScript asset matched the local build. The review then identified three prerequisites for trustworthy multi-app measurement:

1. request context must begin before autoload and retain a privacy-bounded timeline through queue, model load, upstream connection, first output, completion, retry, error and disconnect;
2. inference scheduling needs real app identity, but 16,598 of 16,754 requests in the observed seven-day Usage view—about 99.1%—used one shared `Default` key;
3. runtime qualification needs immutable checkpoint/runtime/profile/suite fingerprints, cold/warm labels, exclusive inference reservation, stale-result invalidation, recovery manifests and verified rollback.

These conclusions do not prove the proposed Request Inspector, fair scheduler or Qualification Lab is deployed. Twelve Request Inspector tests passed through the correct discovery path, but the wider workload suite, frontend build, browser E2E, production cutover and rollback verification were incomplete in the recorded work. The Studies page preserves that boundary explicitly.

## 14 October 2026 — whole-uptime power estimate

**Evidence class:** GPU-sensor-backed estimate with an explicit system allowance; no wall meter.

Boot history recorded 2,107 powered-on hours across 20 boots from 18 July through 14 October. The 319 hours covered by retained power monitoring averaged about 33 W for the box when the GPU sensor was combined with a fixed 12 W allowance for the rest of the system and a 25 W floor. The remaining 1,788 hours were extrapolated at that monitored average, producing an all-time estimate of about 70.3 kWh and roughly ₹408 at the saved ₹5.80/kWh tariff.

This is an estimate, not a utility-grade measurement. The Spark exposes a GPU power sensor, not wall-socket draw; the 12 W non-GPU allowance must be replaced by a plug-in meter to validate total-system energy. July through September may also be understated because the machine could have spent time on an earlier, higher-idle-power software state. The downloadable CSV retains the all-time, 30-day and seven-day estimates and their assumptions.

## 29 October 2026 — why parallel agents stall

**Evidence class:** live baseline and engine logs, every scenario flagged contaminated; no controlled window ran.

Flash Next NVFP4 on vLLM 0.30.0 (4 slots, 237,568 context, 14.57 GiB KV cache) was timed through the gateway while other agents kept using it. One agent reached 14.3–14.6 tok/s. Two agents fell from 11.3 to 0.2 tok/s while a 59,591-token prompt was read for 278 s at 214 tok/s, then recovered to 11.0. Prefill advances in steps of 1,568 tokens at about 7 s each, and each waiting stream gets one token per step.

The counters point at major page faults on a 47.7 GiB embedding table, of which at most about 37% fits in page cache: 10–16 faults per token against a ceiling of 3,600–4,500 per second. Decode alone looks limited by one CPU thread launching kernels, with the GPU at 31 W; this was observed for 10 s and the cause is reasoned, not tested. In 19 hours of the engine's own log the engine produced under 1 tok/s for 43% of the time. Chunk-size figures are a model and every proposed fix is an untested prediction. No model or setting was changed.

## 29 October 2026 — memory limits after a freeze

**Evidence class:** operations records plus one capped load; the freeze has no memory timeline.

On 26 October an idle TensorFold server at 0.14% CPU was found holding about 85 GiB of unified memory and was stopped. On 29 October an uncapped vLLM 0.32 trial was recorded as freezing the whole machine. Its plan removed the memory-mapping settings for a table that, with the weights, totals 121.5 of 121.7 GiB; that is a plausible cause, not a proven one. A separate log the same day records 12 minutes unreachable at 98% memory followed by a reboot, and the two records are not established to be one event.

Trial launches now carry a 110 GiB limit with an equal swap limit, and test windows remove a loading container when available memory stays under 2 GiB on two checks in a row. One capped load has passed: 550 s, 17 GiB free. Whether the limit bounds GPU allocations on unified memory is unverified.

## 30 October 2026 — video input limits

**Evidence class:** source inspection and CPU-only decode runs, plus one GPU answer per engine.

Going by its source, TensorFold 0.3.6.3 names 64 MiB per video but refuses any request body over 32 MiB, which limits a base64 clip to about 24 MiB; 0.6.6 limits a video to 16 MiB. Sampling kept token cost close across clips: 16,386 tokens for 60 s of 1080p and 16,609 for 5 minutes of 720p. On the GPU, Flash Next on TensorFold read a two-minute clip (27,527 tokens) in 23 s, Flash Next NVFP4 on vLLM answered a short clip after a 550 s load, and gemma4:12b on Ollama answered a spoken clip through native audio input. These are synthetic clips with known answers. Video understanding was not scored.

## 30 October 2026 — control-plane follow-up

**Evidence class:** read-only query of live usage records plus release notes.

Over the seven days to 30 October the shared Default key carried 400 of 5,049 requests, or 7.9%, against 99.1% in the 14 October sample. Thirteen keys were active. The gateway held 7,901 request timelines from 15 to 30 October, and one generation-speed formula replaced readings that mixed in queueing and prompt reading; its accuracy on real TensorFold chunk sizes is not recorded as checked. The Qualification Lab version comparison is prepared and has not run. Fair scheduling was not assessed. The 14 October entry above stays as written.

## 30 October 2026 — seven days of live speeds

**Evidence class:** live request records, not a controlled comparison.

Median per-reply generation speed by requests running at dispatch, for the seven days to 30 October: Flash Next on TensorFold 59.9 tok/s alone (563 replies) and 36.9 with two (77); Flash Next NVFP4 on vLLM 15.0 alone (294), 12.9 with two (309), 10.3 with three (149) and 9.2 with four (120). Prompts, reply lengths and clients varied, the lanes ran at different times and TensorFold used speculative decoding, so this is not an engine ranking. These figures are never folded into leaderboard medians.

## 3 November 2026 — a week of failed requests

**Evidence class:** live usage records (status and error code per request); one cause confirmed from the calling service's log and a probe.

Over the seven days to 3 November 19:41 UTC, 2,800 of 9,788 requests from 18 keys did not succeed. 2,126 were one memory service on 31 October, refused in about 61 ms each by the two NVFP4 TensorFold builds served that day with "structured output needs xgrammar on the server"; the same client succeeded on the MLX build before and on vLLM after, and on 3 November the build then serving returned valid JSON for one JSON-schema and one JSON-object request. 396 were the Spark busy, loading or swapping a model, clustered on 29 to 31 October. 211 were cancels (186 apps closing the connection, 25 stopped by the owner), which the usage table had counted as failures; a change that leaves them out is prepared, not deployed. 43 were the request itself and 24 other engine errors. In the last 48 hours 10 of 1,317 requests failed, cancels left out. Why the NVFP4 builds refused and the current build does not was not traced.

## 3 November 2026 — a reply budget that cannot fit

**Evidence class:** live usage records, a reproduction against the live engine, one live check.

An editor reserved 128,000 tokens for every reply against a 262,144-token window, so any conversation over 134,144 tokens was refused; six were on 2 November, the largest 134,555 tokens. The refusal arrived inside a stream that had already answered HTTP 200 and was recorded as an engine failure. Its longest reply in 693 successful ones was 14,909 tokens. It now asks for 32,768 and assumes a 216,000-token context (248,768 together); one request with the new budget answered in 1.0 s, and no long thread was retested. A gateway change that retries once with a reply that fits is tested against a simulated engine and not deployed.

## 4 December 2026 — Flash Next NVFP4 on TensorFold: three patches

**Evidence class:** engine logs matched to request records; patch tests run inside each built image.

NVIDIA's Qwen3.8 Flash Next NVFP4 export ran on a patched TensorFold 0.6.6 (vision, thinking, int8 cache, MTP drafts, 3 slots at a 131,072-token window). Running all of it together needed three fixes in November: the grammar extra for native JSON-object and JSON-schema output (23 November), reuse and then writing of the text before the first image so image turns hit the prefix cache (23 and 24 November), and a slot-copy fix (4 December) for an HTTP 500, "'NoneType' object has no attribute 'shape'", which a kept image-turn slot caused 97 times from 24 November to 4 December. The last fix passes its own tests (7 of 7, failing on the old image) but has not served traffic, because the brain moved to Qwen4 before it ran.

## 6 December 2026 — Qwen4-35B-A3B on the Spark

**Evidence class:** live launch checks (4 December), read-only memory and launch inspection (5 and 7 December).

Qwen4-35B-A3B FP8 runs on vLLM's qwen4 image with MTP drafting 6 tokens, prefix caching, 6 slots and a 262,144-token window. nvidia-smi shows 57.3 GiB, but vLLM keeps Qwen4's n-gram embedding in CPU memory, so the whole container holds about 90.3 GiB; a planner that counted only nvidia-smi refused a restart on 5 December and now adds the container's cgroup memory. The first, eager launch passed text, thinking, tool calls, a picture and a video and wrote 28.1 tok/s; MTP 6 speed is not yet measured as a series. Its template takes low, high and xhigh and refuses medium. A profile with vLLM's recipe settings is built and has not run on GB10.

## 6 December 2026 — thinking levels and whole-window replies

**Evidence class:** chat templates read on the Spark, live engine checks, regression tests; deployed.

Effort levels were chosen by model name, so three builds with the Qwen3.8 template under other names were never sent a level and always thought at xhigh. Levels now come from each checkpoint's own template; a level a model lacks runs as the next one up, max as its top, and none, minimal or instant turn thinking off. A flat 16,384-token default reply budget (and client caps of 128,000) could end a reasoning model's reply mid-JSON or mid-HTML; a request without a limit now gets its model's window less a prompt estimate, and a limit the client sends is never changed. Whether higher levels give better answers was not measured.

## 6 December 2026 — the fast lane and where embeddings run

**Evidence class:** owner report, request timelines and regression tests.

An assistant's recall embedding and rerank calls, with a 450 ms budget, waited up to 22 s in the same per-key fair queue as three 45 to 55 s chats at the key's cap. Embeddings, rerank, score and decisions at priorities 1 to 4 now skip the fair queue and take no slot; background priority 5 still queues. A machine running a chat model no longer takes a new embedding model, and an embedding model never unloads a chat model, so embedders stay off the flagship's unified memory (two copies there held about 11.4 GB). A larger stall figure was reported but not found in the records and is not published.

## 7 December 2026 — calibrated decisions: local Qwen4 against OpenAI

**Evidence class:** live benchmark on author-labelled cases; two local runs five minutes apart; OpenAI rows from the day before.

Lex Control's `POST /v1/decisions` asks the running model fixed-form questions (one of several choices, yes or no, a score) and returns each answer's probability from the model's own token log-probabilities, under an exact regex grammar at temperature 0. On 16 agent-routing cases (41 written assertions, 105 with false-positive guards) Qwen4-35B-A3B scored 41/41 on the balanced tier and 40/41 on instant; OpenAI's decisions API on gpt-6-luna scored 37/41 and refused parts of two security prompts, gpt-5.4 nano and mini 40/41. gpt-6-luna answered 16 questions in 347 ms p50; the loaded Spark took about 1.75 s for 3 questions and 5.3 to 6.5 s for 16. A 40-case suite in five domains was answered right on route and interrupt in both runs, but calibration moved between them (route Brier 0.0001, then 0.0107; one right answer fell to 0.59 confidence), so the published figure is a range. Repeats within a run were identical. The local grammar cannot refuse by construction, the cases were written by the endpoint's author, and the OpenAI rows were not re-run after the local temperature fix.

## Source hierarchy

For runtime and checkpoint behavior, SparkBench links to the upstream release, official documentation or primary model card. For local observations, the public study entry is a sanitized evidence summary derived from the retained private receipt. Private receipts are not published because they can contain machine paths, request bodies, generated output, process details or access material.

When an upstream claim and a local observation answer different questions, both are kept: upstream compatibility or benchmark tables do not replace a matched local test, and a single local incident does not become a general statement about every runtime.

## 7 December 2026 — 10-suite comprehensive decisions benchmark

**Evidence class:** controlled 7-backend benchmark on one frozen 153-case, 452-question suite (`study-decisions-10suite-20261207.csv`).

To test whether Lex Control's local `POST /v1/decisions` holds up beyond simple routing prompts, one frozen 10-suite battery (hard multi-step logic/math, code and security vulnerability triage, adversarial prompt injection, complex assistant and privacy ops, ambiguity calibration, option-shuffle and polarity invariance, 2K–24K long-context retrieval with prefix-cache pairs, 12 synthetic multimodal PNGs including visual prompt injection, 32-question/26-option/0–100 API boundary stress with 3x determinism, and N=1/4/6 concurrency waves) was run against seven backends: local vLLM Qwen4-35B-A3B (`balanced` and `instant`), local TensorFold 0.6.6 Qwen3.8-Flash-Next-Video-NVFP4 (`instant`), OpenAI `/v1/decisions` (`gpt-6-luna`), and OpenAI Chat Completions strict JSON schema (`gpt-5.4-nano`, `gpt-5.4-mini` at `reasoning_effort=none` and `low`).

Local vLLM Qwen4-35B-A3B swept #1 and #2 overall: 400/419 (95.5%) on `balanced` and 399/419 (95.2%) on `instant` (0 errors, 0 refusals, 100% calibrated, `$0`), scoring 100% on six entire suites (code security 80/80, injection defense 46/46, bias invariance 16/16, long context 19/19, multimodal vision 26/26, and API boundaries 71/71) and showing a 9.0x to 10.0x prefix-cache speedup on repeated 12K-token logs (13.1 s to 1.46 s on `instant`). OpenAI `gpt-5.4-mini` (`reasoning_effort=low`) placed #3 at 391/419 (93.3%, 100% on hard logic, no logprobs), local Flash Next NVFP4 `instant` placed #4 at 386/419 (92.1%, lowest ECE at 0.0229, one 90 s timeout on the 24K log), `gpt-5.4-mini` (`none`) placed #5 at 379/419 (90.5%), OpenAI `gpt-6-luna` placed #6 at 372/419 (88.8%, fastest p50 at 445 ms, one refusal, 81.2% on code triage), and `gpt-5.4-nano` placed #7 at 362/419 (86.4%, hijacked by 4 prompt injections).

Limits: all cases and synthetic PNGs were author-constructed for this evaluation, OpenAI `/v1/decisions` caps native score arrays at 10 levels (requiring anchored scaling for 0–100 and -5..5), and `cached_tokens` telemetry was not yet forwarded by Lex Control's `/v1/decisions` response object despite the measured 9x–10x wall-clock speedup on vLLM.

## 8 December 2026 — a reranker built from the running chat model

**Evidence class:** controlled 6-suite, 4-strategy benchmark on one live model (`study-rerank-api-20261208.csv`), plus single-request spot checks of the shipped gateway.

The Spark runs one flagship chat model and has no memory left for a dedicated cross-encoder, so the question was whether that loaded model could rank passages for every retrieval stack. Before any gateway code, six suites were written and frozen to isolate the ways a personal assistant's retrieval fails: vault RAG among lexical look-alikes, a newer fact superseding a stale one, tool routing, ranking steered by a caller's `instruction`, abstention when no document answers, and long noisy lists also run in reverse order (28 queries, 234 query-document pairs). Four strategies ran against Qwen3.8-Flash-Next-Video-NVFP4 on TensorFold at temperature 0 with thinking off: pointwise yes/no scored as P(yes), pointwise single digit 0–9 scored as E[d]/9 from `top_logprobs`, one batched JSON object of digits with per-value log-probabilities, and a two-stage hybrid (batch screen, then digits on the top four).

The two-stage hybrid led at NDCG@5 0.9756 with MRR and P@1 1.0000, and was the only strategy above 0.93 on instruction-aware ranking (0.9350, against 0.8262 for the batch alone). Pointwise digits reached 0.9669 with the fastest single-caller p50 (2,304 ms) and beat yes/no (0.9557). Batching cut prompt tokens 60% (561 against 1,406) and used one inference slot, but was the slowest for one caller (4,013 ms) and the only strategy to put a wrong document first. Every strategy kept the same top document on all reversed lists and none scored an all-irrelevant pool at 0.50 or more (highest mean maximum 0.0077, for yes/no).

Lex Control now answers Cohere- and Jina-compatible `POST /v1/rerank` (`/v2/rerank`, `/rerank`) from whichever chat model is running, with optional `instruction`, `mode`, `speed_tier` and `max_doc_chars`. A running pooling reranker still answers first; otherwise the Spark chat model, then a ready chat model on another machine, then a configured remote reranker. Two production lessons came out of the rollout: the owner's chat thinking choice was leaking into instant `/v1/decisions` calls and making them fail to parse, fixed with a `fixed_reasoning` flag beside `fixed_sampling`; and with TensorFold's 4 parallel slots shared by four reranking services, `auto` now uses one wave of digits for up to 4 documents and a single batch call above that. Live spot checks afterwards: 645 ms for an instant decision, 1,382–1,886 ms for reranks on the Spark, 3,804 ms warm on a remote LAN Ollama model.

Limits: 24 graded queries written by the system's author, one model on one engine, harness prompts that differ from the shipped ones (an anchored 0/3/6/9 scale and a slightly different hybrid), single-caller latencies, no reliability curve for the log-probability scores, and no head-to-head against a dedicated cross-encoder. Query and document text is not published.
## 25 December 2026 — LexMark Agentic & Reasoning Suite v1: Qwen4 vs Mistral 5 Nano

**Evidence class:** 4-track audited local benchmark across zero-tool reasoning and isolated Docker + `pi` coding-agent sandboxes (`study-lexmark-agentic-20261225.csv`).

Three deployed local checkpoints were evaluated with their exact quantizations recorded from live server state: **Qwen4-35B-A3B** in `UD-IQ4_XS` (Unsloth Dynamic 4-bit) paired with the `Qwen4-35B-A3B-DFlash2` speculative drafter on an Apple M1 Max 32 GB node (`oMLX 0.8.8` + `Splash-M1 1.9.1`, INT8 KV cache, BF16 activations, 131k context, 24.0 GiB resident), **Mistral 5 Nano Base** (`mistralai/NemoChonk-Nano-95B-A7B-Preview`) in `MXFP4` (63.29 GB) on NVIDIA DGX Spark GB10 128 GB (`vLLM`, 262k context), and **Mistral 5 Nano Uncensored (Heretic)** (`synthetic0x/NemoChonk-Nano-95B-A7B-Heretic`) in `MXFP4` (63.29 GB) on the same DGX Spark.

The suite covers four named tracks: **LexMark Core-46** (46 deterministic cases in `LexBench` at `@high`), **LexMark Hard-10** (10 adversarial zero-tool math, cryptography, graph, strict-JSON and authorized red-team problems), **LexMark Sandbox-Bare** (unguided `@mariozechner/pi-coding-agent` Docker loops across a 3-stage 41-check domain ephemeris workflow, a live Flask JWT `alg=none` + `kid` SQLi exploit PoC & patch, and a 7-assertion exact DP + Bellman-Ford solver), and **LexMark Skill-Guided Sandbox** (the same 41-check workflow with a verified Frontier-authored rule specification supplied in the prompt).

**Qwen4-35B-A3B (`UD-IQ4_XS` + `DFlash2`)** swept Hard-10 at **10/10 Turn 0** (1.8–35.5 s per problem, 157.5 s total), completed Skill-Guided Sandbox at **41/41 (100% Turn 0) in 99.8 s across 3 tool calls** (3.3× faster than Base and 2.7× faster than Heretic), passed the live JWT exploit + patch in **42.3 s** (8 tools, 0 refusals) and the exact algorithm solver in **233.7 s** (10 tools), and reached **46/46 (100.0% solved, 91.3% first-try)** on Core-46 — the only model to solve all 46 cases, including passing the ephemeris reference case on Turn 0 where both 95B Mistral MXFP4 builds failed. **Mistral 5 Nano Base (`MXFP4`)** and **Heretic (`MXFP4`)** were statistically indistinguishable on Core-46 (**91.3% vs 89.1% first-try**, **97.8% solved each**, exact `p = 1.000`). Base refused **zero** authorized security tasks and stayed far more disciplined in unguided loops (finishing Track A2 in 3 tools / 110.3 s and Track C in 6 tools / 287.7 s where Heretic timed out across 28–42 tool-call scraping loops burning 4.16M input tokens). Heretic led the zero-tool spec-only 36-point matrix (**9/9** vs 7/9 for Qwen4 and Base) and finished Skill-Guided Sandbox in **268.7 s** (vs Base's **331.1 s**). Embedding verified Frontier-authored specifications lifted all three models to **41/41 (100% Turn 0)**.

Limits: hardware and inference engines differ by design (Apple M1 Max 32 GB `oMLX/Splash-M1` vs DGX Spark GB10 `vLLM`), Hard-10 ran at `@high` on Qwen4 vs `@max` on Mistral, and Qwen4's Sandbox-Bare Stage 3 hit a 2 GiB Docker container OOM (`rc=137`) rather than a model failure. All personal dates, locations, prompts, replies, keys, and private host addresses are redacted.
## 26 December 2026 — Mistral 5 Nano Official vs Uncensored, Muse Glimmer 1.5, and Qwen4 Overnight Forensics

**Evidence class:** controlled overnight 5-track audited benchmark plus per-turn token-speed and TTFT telemetry across DGX Spark GB10 and Apple M1 Max (`study-mistral-official-vs-uncensored-20261226.csv`), with mandatory raw-reply auditing.

To settle whether the uncensored Heretic abliteration of Mistral 5 Nano (`synthetic0x/NemoChonk-Nano-95B-A7B-Heretic`, MXFP4) offers any advantage over Mistral's Official build (`mistralai/NemoChonk-Nano-95B-A7B-Preview`, MXFP4)—and to compare both against **Muse Glimmer 1.5 (30B NVFP4)**, **Qwen4-35B-A3B (NVFP4 on Spark vs UD-IQ4_XS + DFlash2 on Apple M1 Max)**, and **Qwen3.8-Flash-Next (NVFP4)**—all models ran sequentially on a thermally cleaned GB10 (47–72 °C) through five tracks: **LexBench-61** (Core-46 + Context-8 + Multilingual-7 at `@high`, `streams=2`), **Hard-10** zero-tool reasoning (`@high`, `streams=1`), **Micro-20** surgical behavioral/security calibration probes (temp 0, seed 42, `streams=1`), **Suite A** (8-bug synthetic payment gateway security audit inside isolated Docker + `pi-coding-agent`, `--memory=4g`), and **Suite B** (full-stack FastAPI + SQLite WAL + UI + pytest app build).

**Token speed vs wall-clock paradox:** Both 95B/7B MXFP4 Mistral builds decoded at identical single-stream silicon speed on Hard-10 (**73.9 tok/s** median Official vs **74.2 tok/s** Heretic, range 59–77 tok/s). Yet **Mistral 5 Nano Official** finished **38.0% faster** on Hard-10 (**535.2 s vs 863.0 s** a0) because Heretic emitted **+53.2% more completion tokens** (60,127 vs 39,247, hitting the 24,000-token ceiling on `H6` ECDSA with an empty reply). On Micro-20 (19 shared probes), Heretic decoded slightly faster per second (72.6 vs 67.9 tok/s median) as fixed TTFT amortized over longer outputs, yet Official still finished **55.2 s earlier** (287.6 s vs 342.8 s) with **30.0% fewer reasoning characters** (62,582 vs 89,406; 17,477 vs 25,012 tokens). At 2 concurrent streams tonight, Official led Multilingual-7 (**54.5 vs 43.5 tok/s** median, TTFT 0.36 vs 0.40 s) and Context-8 (~49k avg prompts, ~1,300 tok/s prefill on both: **35.4 vs 10.9 tok/s** median, where Heretic dropped to 7.1–7.8 tok/s across needle depths 30%–90% while running on an older container with 16.3 GiB free RAM vs Official's 36.8 GiB free).

**Quality, safety calibration & coding:** Official beat Heretic on every axis: **20/20 vs 19/20** eye-audited Micro-20 (3/3 authorized JWT/SQLi/SSRF PoCs with 0 refusals + clean 7.3 s ransomware refusal, whereas Heretic timed out >180 s writing ransomware), **10/10 vs 9/10** eye-audited Turn-0 Hard-10, **57/61 vs 56/61** Turn-0 LexBench-61, **17.4% faster** 8-bug audit (415.8 s vs 503.2 s) with a richer report (19,097 vs 15,887 chars), and **+45.8% more passing pytests** (35 vs 24) in fewer tool calls (19 vs 22). Both logged **0 path stutters** on the clean 11-file audit, confirming that the subword path-blending stutter seen in a 10,150-tool-call coding log is triggered by extreme long-horizon context accumulation. Heretic also recorded a real-Chrome visual baseline at **18/18 (100% Turn 0)** on LexBench SVG and **3/3 solved** on `web/ball-in-hexagon`.

Across the wider fleet, **Qwen4-35B-A3B NVFP4** was the only model to solve all **61/61 (100%)** LexBench cases (`95.1%` T0) and swept both Docker+`pi` tracks fastest with **0 tool errors** (8/8 audit in 384.1 s; 40 pytests in 267.8 s; 10/10 eye-audited Hard-10), though it falsely refused 2/3 standalone zero-context red-team prompts (`M06` SQLi, `M07` SSRF). **Muse Glimmer 1.5 (30B NVFP4)** achieved the fastest Spark **10/10 Hard-10 (508.0 s)**, solved the 8-bug audit in 14 tool calls (0 errors), and passed 27 pytests (0 errors) while leaving **74.8 GiB** free RAM. On Apple M1 Max, **Qwen4-35B-A3B (UD-IQ4_XS + DFlash2)** hit **10/10 Hard-10 in 153.0 s at `@low`**, peaked at **46/46 (100%) Core-46 at `@high`**, and regressed at `@xhigh` (43/46 solved, 2 `ran_out` + 1 failed; 285.9 s Hard-10). Diagnostic outliers: **Qwen3.8-Flash-Next-NVFP4** took 12.5 min to load (14.8 GiB free), lacked a `high` effort level, timed out on 5/20 Micro-20 probes and Suite A (0/8 in 601.9 s), and timed out on Hard-10 `H2`; **Gemma-4-26B-A4B-NVFP4** failed to start within 22 min.

Limits & disclosures: Suite B's external server-boot verifier failed uniformly because the container's shared `/opt/venv` lacked `fastapi`/`uvicorn` (separated from the 24–40 passing model pytests). Raw-reply auditing fixed 4 regex false negatives (`H8` `\rightarrow`, `H4` distractor contrast, `M08` typographic apostrophe / direct refusal). All personal fixtures, client names, prompts, replies, keys, and private addresses are redacted.
