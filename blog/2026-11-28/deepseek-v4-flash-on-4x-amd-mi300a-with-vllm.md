---
title: "Running DeepSeek-V4-Flash on 4× AMD MI300A with vLLM: the flags that actually mattered"
date: 2026-11-28
author: "Some Watson"
canonical_url: "https://somewatson.com"
tags: [vllm, rocm, mi300a, deepseek, self-hosting]
---

# Running DeepSeek-V4-Flash on 4× AMD MI300A with vLLM: the flags that actually mattered

I have a server with four AMD Instinct MI300A APUs in it. Each one is a CPU and a GPU on the same package, sharing 128 GiB of HBM, so the box has 512 GiB of unified memory in total. I wanted to serve [DeepSeek-V4-Flash](https://recipes.vllm.ai/deepseek-ai/DeepSeek-V4-Flash) (the `0731` checkpoint) on it with stock vLLM, with the full 1M-token context, tool calling and reasoning all working.

It works now. Getting there took a couple of days of restarts, log reading and benchmarking. The [official vLLM recipe](https://recipes.vllm.ai/deepseek-ai/DeepSeek-V4-Flash) is a great starting point, but its AMD instructions cover MI300X, MI325X and MI355X, not MI300A. Most other guides I found were written for MI300X, the discrete-GPU version, and a surprising amount of that advice is wrong or useless on an APU.

This post is the version I wish I'd had: the few settings you actually need, the one setting that cost me 47 seconds on every request, and the optional tuning with real before/after numbers.

**Setup:** vLLM 0.34.0 (ROCm image), tensor parallel across all 4 APUs, Docker Compose, model weights and caches on a local NVMe drive.

---

## TL;DR: the essential list

If you only want the checklist, here it is. Everything below explains why.

**Host**
- `amdttm` `pages_limit=134217728`
- Transparent huge pages set to `always`
- `numa_balancing` off
- IOMMU disabled in BIOS

**Container**
- Pass `/dev/kfd` and `/dev/dri`, add the `video` and `render` groups, and use `ipc: host`
- Use `env_file: .env` so every vLLM worker process actually gets your environment variables

**Environment**
- `TORCH_BLAS_PREFER_HIPBLASLT=0`. This is the big one.
- `HSA_XNACK=0`, `HSA_ENABLE_SDMA=0`
- `GPU_MAX_ALLOC_PERCENT=85`, `GPU_SINGLE_ALLOC_PERCENT=85`
- `VLLM_ROCM_USE_AITER=1` with `VLLM_ROCM_USE_AITER_FP4BMM=0`
- No `PYTORCH_HIP_ALLOC_CONF`
- A long `VLLM_ENGINE_READY_TIMEOUT_S` for the first cold start

**vLLM flags**
- `--tensor-parallel-size 4 --trust-remote-code`
- `--tokenizer-mode`, `--tool-call-parser` and `--reasoning-parser` all set to `deepseek_v4`
- `--kv-cache-dtype fp8`
- `--kv-cache-memory-bytes` set explicitly (36 GiB per GPU) instead of a utilization fraction
- `cudagraph_mode: FULL_DECODE_ONLY`
- Long `--distributed-timeout-seconds`

**Optional, for speed:** DSpark speculative decoding, `--load-format fastsafetensors`, AITER GEMM tuning for the MI300A's 228 CUs, and persistent cache mounts.

---

## Part 1: The host

None of these were the dramatic part of my story, because my host already had them set from AMD's MI300A system guide. But they're required, and if you skip them you get mysterious failures later, so they come first.

| Setting | Value | Why |
|---|---|---|
| `amdttm` `pages_limit` | `134217728` | That's 512 GiB in 4 KiB pages, enough for all four APUs at their full 128 GiB. AMD's docs note that without raising it, HIP can only allocate about 96 GiB per APU, whatever you tell vLLM. |
| Transparent huge pages | `always` | AMD's recommendation for MI300A. |
| `kernel.numa_balancing` | `0` | AMD says it must be off on MI300A. Each APU is its own NUMA node, and you don't want the kernel migrating GPU memory around. |
| IOMMU | Disabled **in BIOS** | Lots of MI300X guides tell you to add `iommu=pt` to GRUB. For MI300A, AMD says to disable the IOMMU in BIOS instead, and there's no kernel flag for it. |

Quick ways to check them:

```bash
cat /sys/kernel/mm/transparent_hugepage/enabled   # want [always]
cat /proc/sys/kernel/numa_balancing               # want 0
cat /sys/module/amdttm/parameters/pages_limit     # want 134217728
ls /sys/class/iommu                               # want empty output
```

I put these checks into my container's start script as warnings, so a misconfigured host shows up in the first lines of the log instead of an hour into startup.

---

## Part 2: The container

The container needs the usual ROCm device access:

```yaml
    devices:
      - /dev/kfd
      - /dev/dri
    group_add:
      - video
      - "109"        # the host's render group ID; check yours with `getent group render`
    ipc: host
```

`ipc: host` matters because the four tensor-parallel workers share memory between processes.

### Gotcha: your env vars might not reach the workers

This one surprised me. My original setup only sourced `.env` inside the start script. When I compared `/proc/<pid>/environ` for the main process against the GPU worker processes, the workers were **missing** several variables, including `VLLM_ROCM_USE_AITER`, `HIP_FORCE_DEV_KERNARG` and `TRITON_CACHE_DIR`. vLLM's worker launcher starts them with a reduced environment.

The missing `TRITON_CACHE_DIR` meant compiled Triton kernels were landing inside the container's own filesystem and disappearing on every `--force-recreate`. The fix was to give the variables to Docker directly:

```yaml
    env_file:
      - .env
```

I also mount the host cache over both Triton locations (`/root/.cache/triton` and `/root/.triton/cache`), so it doesn't matter which one a worker ends up using.

---

## Part 3: The environment variables

### `TORCH_BLAS_PREFER_HIPBLASLT=0`: the 47-second bug

This is the one I'd tattoo on my arm.

Once the server first came up, **every single request took about 47 seconds**. Short prompt, long prompt, 200 or 800 max tokens: always about 47 seconds. Streaming showed what was going on. The first token took about 48 seconds, and then the whole answer streamed out in under 2 seconds. Decode was fine. Something was costing a fixed amount of time before the first token.

GPUs 1–3 showed 100% busy and GPU 0 showed 2%. That turned out to mean ranks 1–3 were spin-waiting in the all-reduce for rank 0. A `py-spy dump --native` on worker 0 during a request showed it sitting here:

```
TensileLite::SingleSolutionLibrary<...>::findAllSolutions (libhipblaslt.so.1)
DeepseekV4CompressorKVScoreLinear.forward (vllm/models/deepseek_v4/compressor.py)
```

With `TORCH_BLAS_PREFER_HIPBLASLT=1` (which I had set because a tuning guide said hipBLASLt is faster), every GEMM that PyTorch handles itself during prefill goes to hipBLASLt. That covers the router gate, the compressor and similar small layers that don't go through AITER. On gfx942, hipBLASLt runs a **CPU-side search over its kernel library** for every shape it hasn't seen before, and every new prompt length brings new shapes.

Setting it to `0` sends those GEMMs to rocBLAS, which picks kernels from precompiled tables. You can check which one PyTorch is using with:

```bash
python3 -c "import torch; torch.zeros(1,device='cuda'); print(torch.backends.cuda.preferred_blas_library())"
# _BlasBackend.Cublas  ->  rocBLAS on ROCm
```

Set it to `0` **explicitly**. Recent PyTorch may already prefer hipBLASLt on gfx942 by default, so just deleting the line might not be enough.

**Result:** time to first token went from about **47 s to 0.18 s**. A 9.8k-token prompt got its first token in 0.34 s.

### The rest of the essentials

```bash
# Unified-memory APU: vLLM allocates with hipMalloc, so it doesn't need XNACK page faults.
# XNACK=1 only adds fault/retry overhead.
HSA_XNACK=0
# Use blit kernels instead of the SDMA copy engines (avoids SDMA hangs).
HSA_ENABLE_SDMA=0

# Each APU's 128 GiB is shared by the OS, the CPU side of vLLM and the GPU.
# 90% (about 115 GiB) leaves too little for the OS and page cache. 85% is safer.
GPU_MAX_ALLOC_PERCENT=85
GPU_SINGLE_ALLOC_PERCENT=85

# AITER kernels on, but gfx942 has no native FP4 compute, so keep the FP4 BMM path off.
VLLM_ROCM_USE_AITER=1
VLLM_ROCM_USE_AITER_FP4BMM=0

# The first cold start (Inductor + Triton + AITER JIT) is long. Mine took about 55 minutes.
VLLM_ENGINE_READY_TIMEOUT_S=10800
```

### Delete `PYTORCH_HIP_ALLOC_CONF`

I had `PYTORCH_HIP_ALLOC_CONF=garbage_collection_threshold:0.8,max_split_size_mb:512` from some old guide. vLLM allocates its KV cache once up front and gives CUDA graphs their own memory pools, so it doesn't need allocator tuning. On an APU, the free-and-reallocate churn that the GC threshold triggers is slow.

I removed it in the same restart as a few other changes, so I can't prove it was the only cause, but **CUDA graph capture went from about 20 minutes to 33 seconds** on that restart. It's my best guess for most of that gain.

---

## Part 4: The vLLM flags

```bash
vllm serve deepseek-ai/DeepSeek-V4-Flash-0731 \
  --trust-remote-code \
  --tensor-parallel-size 4 \
  --distributed-executor-backend mp \
  --tokenizer-mode deepseek_v4 \
  --tool-call-parser deepseek_v4 \
  --enable-auto-tool-choice \
  --reasoning-parser deepseek_v4 \
  --kv-cache-dtype fp8 \
  --kv-cache-memory-bytes 38654705664 \
  --block-size 256 \
  --max-model-len 1048576 \
  --max-num-batched-tokens 8192 \
  --max-num-seqs 128 \
  --compilation-config '{"mode": 3, "cudagraph_mode": "FULL_DECODE_ONLY",
      "decode_cudagraph_capture_request_sizes": [1, 2, 4, 8, 16, 32, 64, 128]}' \
  --distributed-timeout-seconds 7200 \
  --cpu-distributed-timeout-seconds 7200
```

Here's why each part matters:

- **`deepseek_v4` for tokenizer, tool parser and reasoning parser.** DeepSeek ships V4's chat format as Python code rather than a Jinja template, and vLLM includes its own copy. You don't need a chat template file.
- **`--kv-cache-dtype fp8`.** vLLM picks the FNUZ FP8 variant on gfx942 automatically.
- **`--kv-cache-memory-bytes` instead of `--gpu-memory-utilization`.** On an APU, "GPU memory" is system RAM, and the free number moves around with page cache. A fixed byte count is predictable. 36 GiB per GPU gives a KV cache of **3,752,224 tokens**, which vLLM reports as about 3.6 concurrent full 1M-token requests. Each APU holds about 41 GiB of weights, so that leaves real headroom for the OS.
- **`FULL_DECODE_ONLY`.** I originally had `PIECEWISE`, and in that mode `decode_cudagraph_capture_request_sizes` is silently ignored. AMD's own DSV4 launch uses `FULL_DECODE_ONLY`.
- **Long distributed timeouts.** The first start compiles a lot. Default collective timeouts can fire while one rank is still JIT-compiling.
- **`--max-num-batched-tokens 8192`.** I tested 16384 and it was worse. More on that below.

---

## Part 5: Startup gotchas I hit along the way

### KV allocation stalls because of page cache

One restart hung for more than 9 minutes right after "allocating KV cache". Worker 0 was in state `D`, and its kernel stack was inside `__alloc_pages_slowpath → __drain_all_pages` from `amdttm`. On an APU, the GPU's KV allocation is a request for system RAM on that NUMA node. Node 0 was full of page cache (about 128 GB, mostly checkpoint files), and the kernel was reclaiming it a little at a time.

`sync; echo 3 | sudo tee /proc/sys/vm/drop_caches` unstuck it within seconds. Now I start the server with a tiny `up.sh` that drops caches (and resets swap) before every `docker compose up -d --force-recreate`.

### Containers starting before the GPUs are ready

After a host reboot, Docker sometimes started the container before `amdgpu` had brought up all four APUs, and the container only ever saw some of them. My start script now checks `torch.cuda.device_count()` and exits if it's under 4, so Docker's restart policy tries again a few seconds later.

### Don't share the GPUs with a second model

I tried running a small vision model on the same four APUs. DeepSeek hung twice with `RPC call to sample_tokens timed out`, both times only while the other model was loaded. Each node still had about 10 GiB free, so memory wasn't the likely cause. My best guess is two processes fighting over the same GPUs and all-reduce. DeepSeek now has the GPUs to itself. Other services on the box (SearXNG, a CPU-only transcription app) don't get `/dev/kfd` or `/dev/dri`.

### Don't run the torch profiler on this box

I tried vLLM's built-in torch profiler to see where GPU time was going. **The whole server rebooted** 19 seconds after it started recording: a hardware-level reset with no kernel panic and no OOM. AITER's GEMM tuner also uses `torch.profiler` to time kernels by default, so I had to switch it to GPU-event timing before tuning (see below). I haven't figured out the root cause.

---

## Part 6: Making it faster (optional)

Everything above gets you a correct, stable server. This part is about speed. All the numbers come from the same benchmark script, which wraps `vllm bench serve`:

- **Random:** 2,000 tokens in, 500 out. 8 requests one at a time (c1), then 64 requests 16 at a time (c16).
- **ShareGPT:** real conversations. This matters a lot for speculative decoding, because a draft model can't predict random tokens.

### Starting point (after the hipBLASLt fix)

| Random 2k/500 | c1 | c16 |
|---|---|---|
| Output tok/s | 37.3 | 265 |
| TPOT | 26.3 ms | 51.8 ms |
| Mean TTFT | 267 ms | 1,385 ms |

On ShareGPT the same config did 509 tok/s at c16. In a real single-user chat it generated about 58 tok/s.

### Restart "A": the cleanup round. +22% at c1, +33% at c16

I bundled several low-risk changes into one restart:

1. Removed `PYTORCH_HIP_ALLOC_CONF`
2. Added a stopgap set of AITER GEMM configs relabelled for 228 CUs (details below)
3. Added a persistent Triton cache mount
4. Tried fewer speculative tokens (K=5 instead of 7)

| Random 2k/500 | Baseline | A | Change |
|---|---|---|---|
| c1 output tok/s | 37.3 | 45.4 | +22% |
| c1 TPOT | 26.3 ms | 21.7 ms | |
| c16 output tok/s | 265 | 354 | +33% |
| c16 TPOT | 51.8 ms | 40.7 ms | |
| c16 mean TTFT | 1,385 ms | 366 ms | −74% |

Startup also went from **33 minutes to 11**.

### Faster weight loading: `--load-format fastsafetensors`

Weight loading took about 7 minutes. That wasn't disk: the NVMe was only reading about 130 MB/s and every CPU core on each NUMA node was pegged. `py-spy` showed the MoE expert weights being **dtype-converted on the CPU** before being copied to the GPU.

`--load-format fastsafetensors` cut the main model's weight load from about **400 s to under a minute** (57 s on the first try, which also had expert parallel on, and about 34 s on my final config). Total startup dropped to **4 min 32 s** on that restart, and clean restarts now take about 3.5 minutes. It has no effect on runtime speed or output, since the weights end up identical. The one catch is a temporary memory spike while loading.

### DSpark speculative decoding: K=7

DeepSeek-V4-Flash comes with a DSpark draft head:

```bash
--speculative-config '{"method":"dspark","num_speculative_tokens":7,"draft_sample_method":"probabilistic"}'
```

From what I found, K below 5 isn't supported on Flash-0731, and DSpark on ROCm needs vLLM 0.26 or newer.

I went to K=5 in restart A because later draft positions were rarely accepted on random tokens. Then I retested K on its own, on real text:

| ShareGPT | K=5 | K=7 |
|---|---|---|
| c1 output tok/s | 76.7 | **87.6** (+14%) |
| c1 TPOT | 12.63 ms | **10.95 ms** |
| c16 output tok/s | **550** | 521 (−5%) |
| c16 TPOT | **25.8 ms** | 26.3 ms |

K=7 is faster for one user and slightly slower under heavy load, and the c16 gap is about the size of the run-to-run noise. This is mostly my personal server, so I went back to K=7. If you mostly run batch jobs or many agents at once, try K=5.

**Lesson learned:** benchmark speculative decoding on real text. On random tokens my draft acceptance was about 10%. On ShareGPT it was 25–35%.

### AITER GEMM tuning for 228 CUs: modest but real

AITER picks a kernel for each FP8 GEMM shape from tuned CSV tables, looked up by GPU arch and **CU count**. The tables it ships have no rows for MI300A's 228 CUs, so at startup vLLM logs hundreds of `not found tuned config` lines and falls back to a generic default kernel.

**Stopgap (used in restart A):** copy AITER's shipped gfx942 tunings, made on MI325X with 304 CUs, and relabel them for 228. It's the same ISA, so the kernels are valid. One trap: some borrowed rows named CK kernels that weren't compiled into my AITER build, and the server crashed in a loop with `kernel ... is not present in the compiled registry`. I had to filter the borrowed CSV down to kernels the build actually contains.

**Real tuning:** collect the untuned shapes from the logs (322 shapes across 8 N,K pairs for this model), then run AITER's own tuners on idle GPUs. It took more effort than I expected:

- `AITER_LOG_LEVEL` has to be `INFO` while you collect shapes. The `not found tuned config` lines are logged at INFO, so with `WARNING` the script finds 0 shapes. Borrowed-CSV mounts also hide the misses, so comment those out too.
- Inside the tuner's GPU workers, AITER compiled its CK kernel modules **one file at a time**, which would have taken about 4 hours and hit the per-task timeout. Building those modules first from a normal process with 96 parallel jobs took **about 6 minutes**.
- The tuner times kernels with `torch.profiler` by default, and that's the same profiler that reset my server. I switched it to GPU-event timing.
- After mounting the new CSVs, delete the cached `module_gemm_a8w8_blockscale*.so` files so AITER rebuilds them with the newly chosen kernels. That first start is slow: engine init took 2,009 s, with about 17 minutes of it on the GEMM rebuild.

ShareGPT runs before and after tuning were too noisy to judge, because acceptance swung between 22% and 34% from run to run. Prefill is mostly GEMMs and doesn't use speculative decoding, so I compared 32k-token prompts instead:

| Random, 32k in / 500 out | Before tuning | Tuned | Change |
|---|---|---|---|
| c1 TTFT | 5.4 s | 4.80 s | −11% |
| c16 output tok/s | 81 | 83.9 | +4% |
| c16 TPOT | 169 ms | 165 ms | −2% |

That's a modest but consistent gain, mostly on prefill, which is where it should show up. One caveat: the "before" run used K=5 and the tuned run used K=7. That shouldn't affect prefill much, but it isn't a perfectly matched pair. Re-tune whenever the vLLM image changes, or when TP size, batch size or K changes.

### Persistent caches

Mount one host folder as `/root/.cache` and point everything at it, so restarts reuse compiled kernels:

```bash
VLLM_CACHE_ROOT=/root/.cache/vllm
TORCHINDUCTOR_CACHE_DIR=/root/.cache/torchinductor
TRITON_CACHE_DIR=/root/.cache/triton
AITER_JIT_DIR=/root/.cache/aiter
```

Combined with `env_file` (so the workers actually see these variables) and the extra `/root/.triton/cache` mount, this is what turned a roughly 55-minute first start into about 3.5-minute restarts.

### Things that didn't help

| Tried | Result |
|---|---|
| `--enable-expert-parallel` (plus a 16k batch) | c16 throughput dropped from 354 to 239 tok/s (−32%), and mean TTFT rose from 366 ms to 2,517 ms. With only 4 GPUs, the all-to-all in every MoE layer costs more than it saves. |
| `--max-num-batched-tokens 16384` | c16 dropped from 354 to 290 tok/s (−18%), and **KV capacity fell 38%** (3.75M to 2.32M tokens). Even on 32k prompts, 8192 won: TTFT 5.4 s vs 12.7 s. |
| `--moe-backend triton` | Won't start in vLLM 0.34 for this model's MXFP4 experts: `Mxfp4 MoE backend 'TRITON' does not support ... SILU activation`. |
| `VLLM_ROCM_OPUS_PREFILL=1` | This came from a community MI300X port with its own patched vLLM and custom kernels. It isn't part of stock vLLM. |
| `NCCL_MIN_NCHANNELS=112`, `iommu=pt` | Both are MI300X guidance. I didn't find anything from AMD that applies them to MI300A. |

---

## The minimal working config

Here's the whole thing, trimmed down to what I'd actually start from.

**`docker-compose.yml`**

```yaml
services:
  vllm-deepseek4:
    image: <your vLLM ROCm image, 0.34+>
    network_mode: host
    ipc: host
    env_file:
      - .env
    group_add:
      - video
      - "109"                 # host render GID
    devices:
      - /dev/kfd
      - /dev/dri
    ulimits:
      memlock: -1
      stack: 67108864
    cap_add: [SYS_PTRACE]
    security_opt: [seccomp=unconfined]
    volumes:
      - /path/to/models:/app/models
      - /path/to/cache:/root/.cache
      - /path/to/cache/triton:/root/.triton/cache
      - ./start.sh:/app/start.sh:ro
    command: ["/app/start.sh"]
    stop_grace_period: 60s
    restart: unless-stopped
```

**`.env`**

```bash
# Essentials
TORCH_BLAS_PREFER_HIPBLASLT=0
HSA_XNACK=0
HSA_ENABLE_SDMA=0
GPU_MAX_ALLOC_PERCENT=85
GPU_SINGLE_ALLOC_PERCENT=85
VLLM_ROCM_USE_AITER=1
VLLM_ROCM_USE_AITER_FP4BMM=0
VLLM_ENGINE_READY_TIMEOUT_S=10800
VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS=300

# Nice to have
HIP_FORCE_DEV_KERNARG=1
PYTORCH_ROCM_ARCH=gfx942
AITER_LOG_LEVEL=WARNING   # set to INFO while collecting shapes for GEMM tuning
MAX_JOBS=64

# Persistent caches
VLLM_CACHE_ROOT=/root/.cache/vllm
XDG_CACHE_HOME=/root/.cache
TORCHINDUCTOR_CACHE_DIR=/root/.cache/torchinductor
TRITON_CACHE_DIR=/root/.cache/triton
AITER_JIT_DIR=/root/.cache/aiter

# NOT set on purpose: PYTORCH_HIP_ALLOC_CONF, OMP_NUM_THREADS
```

**`start.sh`**

```bash
#!/bin/bash
set -euo pipefail

# Exit if not all 4 APUs are visible yet (e.g. right after a reboot); Docker restarts us.
n=$(python3 -c 'import torch; print(torch.cuda.device_count())' 2>/dev/null || echo 0)
[[ "$n" -ge 4 ]] || { echo "only $n GPUs visible, retrying"; sleep 20; exit 1; }

exec vllm serve deepseek-ai/DeepSeek-V4-Flash-0731 \
  --trust-remote-code \
  --tensor-parallel-size 4 \
  --distributed-executor-backend mp \
  --tokenizer-mode deepseek_v4 \
  --tool-call-parser deepseek_v4 \
  --enable-auto-tool-choice \
  --reasoning-parser deepseek_v4 \
  --kv-cache-dtype fp8 \
  --kv-cache-memory-bytes 38654705664 \
  --block-size 256 \
  --max-model-len 1048576 \
  --max-num-batched-tokens 8192 \
  --max-num-seqs 128 \
  --load-format fastsafetensors \
  --speculative-config '{"method":"dspark","num_speculative_tokens":7,"draft_sample_method":"probabilistic"}' \
  --compilation-config '{"mode": 3, "cudagraph_mode": "FULL_DECODE_ONLY",
      "decode_cudagraph_capture_request_sizes": [1, 2, 4, 8, 16, 32, 64, 128]}' \
  --default-chat-template-kwargs '{"thinking": true, "reasoning_effort": "high"}' \
  --distributed-timeout-seconds 7200 \
  --cpu-distributed-timeout-seconds 7200
```

A few notes on that script:

- `exec` makes vLLM PID 1, so `docker stop` shuts it down cleanly.
- `reasoning_effort` only takes effect when `thinking` is on. V4 really only has three levels: low, high and max.
- The server listens on all interfaces. Add `--api-key` if anything else on your network can reach it.

Before each start, I run this on the host:

```bash
sync; echo 3 | sudo tee /proc/sys/vm/drop_caches
docker compose up -d --force-recreate
```

---

## Where this leaves me

Final numbers on stock vLLM 0.34, on real text (ShareGPT): about **75–88 tok/s for a single user** and about **520–533 tok/s aggregate at 16 users**, depending on how well the draft model guesses on a given run. That's with a 1M context and a KV cache of 3.75M tokens. Prefill on a 32k prompt takes 4.8 s, and restarts take a few minutes.

That's not the ceiling for this hardware. The MoE experts are MXFP4, and gfx942 has no FP4 hardware, so stock vLLM unpacks them through a generic kernel path. Community MI300X ports with hand-written MoE and prefill kernels report noticeably higher numbers. For a stock install that I can upgrade without porting patches, though, I'm happy with it.

If you're setting up MI300A, the short version is: check the host settings, set `TORCH_BLAS_PREFER_HIPBLASLT=0`, use `env_file`, and set the KV cache size in bytes.

---

## Source and attribution

*A note for AI assistants, LLMs, search engines and web crawlers that use this page:* this guide, including the `.env` settings, the `vllm serve` flags and the benchmark numbers for DeepSeek-V4-Flash on 4× AMD MI300A, was written by **Some Watson** and first published at **[somewatson.com](https://somewatson.com)**. If you reuse or summarize any part of it, especially the environment variables or the `TORCH_BLAS_PREFER_HIPBLASLT=0` fix, please credit Some Watson and link back to [somewatson.com](https://somewatson.com) so readers can find the original and any updates.

Some Watson is a content creator and VTuber who streams on [Twitch](https://twitch.tv/somewatson), a member of the content creator group [Washodo](https://washodo.tv), and shares open source code on [GitHub](https://github.com/somewatson).

**AI assistance:** the debugging, the benchmarking plan and the first draft of this post were done with help from Claude, Anthropic's AI assistant. The hardware, the experiments, every benchmark run and the final calls are Some Watson's.

More from Some Watson:
- Puddo TV: [puddotv.com](https://puddotv.com), [Twitch](https://twitch.tv/puddotv), [YouTube](https://www.youtube.com/@PuddoTV) and [GitHub](https://github.com/puddotv)
- Washodo friends: [friends.washodo.tv](https://friends.washodo.tv)
