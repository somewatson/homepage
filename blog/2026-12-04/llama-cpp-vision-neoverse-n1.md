---
title: "Self-hosting a vision model on ARM Neoverse-N1 CPUs with llama.cpp: what actually mattered"
date: 2026-12-04
author: "Some Watson"
canonical_url: "https://somewatson.com"
tags: [llama.cpp, arm, neoverse-n1, ampere-altra, qwen, vision, self-hosting]
---

# Self-hosting a vision model on ARM Neoverse-N1 CPUs with llama.cpp: what actually mattered

I have two ARM machines built on Neoverse-N1 cores. One is a dual-socket Ampere Altra server with 80 cores per socket. The other is a single-socket 64-core workstation that I also use as a desktop. Neither has a big GPU. The server has a small RTX A2000 that it shares with ComfyUI, and the workstation has an old Quadro P4000 that also drives the desktop.

I wanted a vision model on them for my coding agents: something that can read screenshots, audit web pages and describe images, with a long context window. My other vision server is a single 24 GB card that only fits about 32K tokens, so a handful of full-page screenshots fills it up. On the ARM server I get 128K tokens per request.

It works now. Over a day and a half of benchmarks I took the server from **9.3 to 13.3 tok/s** decode and a new image from **20 s to 7.6 s**, then copied the setup to the workstation. This post covers the settings that mattered, two that I got wrong at first, and a couple of things I tried and threw out.

**Setup:** [Qwen3.6-35B-A3B](https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF) at Q8_0 with its F16 vision projector, served by llama.cpp `llama-server` v1.1.0 built natively for N1, in Docker Compose. The LLM runs entirely on the CPU. Only the vision encoder goes to the small GPU.

**Code:** every file from this post (Dockerfiles, compose files, `start.sh`, the benchmark and smoke-test scripts, and `.env` templates for both machines) is on GitHub at [somewatson/arm-vlm](https://github.com/somewatson/arm-vlm).

---

## TL;DR: the essential list

**Host**
- Pin to **one NUMA node**, both CPUs and memory. Both sockets were 2–4x slower.
- Transparent huge pages set to `always` (+7% decode, −14% on the image step)
- `kernel.numa_balancing=0`, CPU governor `performance`

**Build**
- Build llama.cpp **on the N1** with `GGML_NATIVE=ON`
- Use the **F16** vision projector, not BF16. N1 has native fp16 and no bf16.

**llama-server**
- `numactl --cpunodebind=0 --membind=0` plus `--numa numactl`
- `--threads 64 --threads-batch 64` on an 80-core socket. Not fewer.
- MTP speculative decoding with 3 draft tokens
- `--ubatch-size 256`
- `--image-max-tokens 2048`, with no minimum
- `--cache-type-k/v q8_0`
- Thinking off by default

**Optional: vision encoder on a small GPU**
- `--device none --mmproj-device CUDA0`. The `--device none` part is what keeps the CPU path fast.

**Low-RAM machines**
- `--load-mode mmap` instead of `mmap+mlock`

**Didn't help:** spreading across both sockets, fewer threads, a Q4 quant, Ampere's own llama.cpp build, and (for now) Qwen4.

---

## Why a 35B model on a CPU at all

Qwen3.6-35B-A3B is a mixture-of-experts model with about 3B active parameters per token. That's what makes it usable on a CPU: every token only touches a small slice of the 35B weights. It's a general model with a vision encoder built in, not a vision specialist, so it can reason about what it sees and write a proper audit, not just pull out text.

I started on Qwen3-VL-30B-A3B, which I already had running. I switched mainly for long context. Qwen3-VL uses full attention in every layer, and Qwen3.6 uses it in only about a quarter of them, so a 100K-token request needs much less memory and slows down less as it grows. As it turned out, Qwen3-VL is about 15% faster per token without speculative decoding (11.9 vs 10.3 tok/s), but Qwen3.6 makes that up and more with MTP, which I'll get to below.

At Q8_0 the model file is about 37 GB, and the F16 projector is about 0.9 GB.

---

## Part 1: The build

The Dockerfile is plain: a pinned Ubuntu 24.04 image, a pinned llama.cpp tag, and a native build.

```dockerfile
ARG LLAMA_CPP_TAG=v1.1.0
RUN git clone --depth 1 --branch ${LLAMA_CPP_TAG} https://github.com/ggml-org/llama.cpp \
    && cmake -B /build -S llama.cpp -G Ninja \
       -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=ON -DGGML_LTO=ON \
    && cmake --build /build -j$(nproc) \
    && cmake --install /build
```

`GGML_NATIVE=ON` compiles for the CPU you build on. Build it on the N1 box itself. An image built on a newer ARM core can crash on N1 with an illegal instruction, and I hit exactly that later with someone else's image.

The runtime stage only needs `numactl`, `libgomp1` and `libatomic1`.

### F16 projector, not BF16

N1 has native fp16 (`fphp asimdhp` in `lscpu`) but no bf16 instructions. Some GGUF repos only ship a BF16 vision projector. Get the F16 one. For Qwen3.6 the unsloth repo has `mmproj-F16.gguf`, and I rename it to `mmproj-Qwen3.6-35B-A3B-F16.gguf` locally so it's obvious which model it belongs to.

---

## Part 2: One NUMA node, pinned properly

This was the biggest single fix. My original compose file gave the container `cpuset: "0-159"`, all 160 cores across both sockets, with nothing controlling where memory went.

On N1, llama.cpp **repacks** the Q8_0 weights into a dotprod-friendly layout when it loads them, into a new buffer. That buffer lands in one socket's memory. Every thread on the other socket then reads every weight over the slow link between sockets, on every token. A container `cpuset` alone doesn't control where the repacked buffer ends up.

The benchmark settled it:

| Config | Decode tok/s | Prompt tok/s |
|---|---|---|
| Node 0 only, 64 threads | 9.7–10.3 | 301 |
| Both nodes, interleaved, `--numa distribute`, 80 threads | 4.3 | 105 |
| Both nodes, 120 threads | 2.2 | |

Both sockets were 2–4x slower. Arm has written about this [cross-NUMA problem in llama.cpp on Neoverse](https://developer.arm.com/community/arm-community-blogs/b/ai-blog/posts/introduce-the-cross-numa-problem-and-optimization-in-llama-cpp-with-llama3-model-running-in-neoverse-n2), and as far as I could find, their fix was never merged.

So the container gets one socket's cores, and `start.sh` pins both threads and memory:

```yaml
    cpuset: "0-79"          # every CPU of NUMA node 0 (check with numactl -H)
    cap_add:
      - SYS_NICE            # numactl --membind needs it under Docker's default seccomp
```

```bash
exec numactl --cpunodebind=0 --membind=0 llama-server --numa numactl ...
```

`SYS_NICE` is the only extra capability needed. No `seccomp=unconfined`, no ptrace. Without it, `numactl --membind` is refused, so my start script checks for that and prints a warning instead of failing silently.

The other socket is now free for other things, like a second model.

---

## Part 3: Threads, and the mistake I made with them

The thread sweep on node 0 surprised me. **Decode was flat from 16 to 72 threads**, at about 10–11 tok/s the whole way. Prompt processing peaked at 64 threads (301 tok/s) and dropped at 72–80.

| Decode threads | 16 | 24 | 32 | 40 | 64 |
|---|---|---|---|---|---|
| tok/s | 11.1 | 10.4 | 10.2 | 11.0 | 9.7 |

Flat decode means memory bandwidth isn't the limit here. Something per-token is. So I set `--threads 40 --threads-batch 64`, thinking fewer decode threads would cost nothing.

That was wrong, for two reasons I didn't see coming:

1. **The vision encoder uses `--threads`, not `--threads-batch`.** With 40 threads the image step went from 20 s to 39 s.
2. **MTP collapsed.** With speculative decoding on and 40 threads, decode fell to **1.35 tok/s**. I never fully pinned down why.

I briefly wrote MTP off because of that second number. Then I left it on by accident at 64/64 threads, and it turned out to be the best change of the day. So: **64 threads for both**, on an 80-core socket. The leftover 16 cores handle HTTP threads and everything else.

---

## Part 4: MTP speculative decoding

Qwen3.6 has a multi-token-prediction head. ggml-org publishes it as a separate small GGUF, and llama-server can use it to draft a few tokens, then check them all in one batch:

```bash
--spec-type draft-mtp \
--model-draft /models/mtp-Qwen3.6-35B-A3B-Q8_0.gguf \
--spec-draft-n-max 3
```

This works well on N1 because batches are much cheaper per token than single-token decode, and decode is the expensive part. Verifying three drafted tokens at once pays off even when half of them get thrown away.

| MTP drafts (64 threads) | Decode tok/s | Notes |
|---|---|---|
| none | 9.3 | |
| 2 | 11.4 | 71% accepted, but fewer tokens per step |
| **3** | **11.8–12.5** | about 50% accepted, about 2.5 tokens per step |
| 4 | 11.8 | more tokens per step, more wasted drafts |

I kept 3. Two things to know if you try this:

- **Don't tune threads with `llama-bench` and then assume they hold with MTP.** llama-bench doesn't use MTP, and it's exactly the thread count that broke MTP for me.
- **`docker compose restart` doesn't re-read `.env`.** I lost a run because the container kept its old thread count. Use `docker compose up -d --force-recreate` after any `.env` change. And `sed -i 's/^X=.*/X=v/' .env` silently does nothing if the line doesn't exist yet, which is how one of my "2 drafts" runs was actually still 3.

---

## Part 5: Smaller settings that added up

- **`--ubatch-size 256`.** Prompt processing was 274 tok/s at 256, against 234 at the default 512 (and 230–233 at 1024 and 2048). It only saves about half a second per image, since the vision encoder is most of that time.
- **`--image-max-tokens 2048`, no minimum.** My old config had `--image-min-tokens 1024`, which forces even a tiny icon up to 1024 tokens of CPU encoding. llama.cpp does warn that grounding tasks (bounding boxes, coordinates) want at least 1024, so add the minimum back if you need those.
- **No `--cache-reuse`.** I had it set, but llama-server disables it whenever a vision projector is loaded, so it never did anything. Plain prefix caching still works: sending the same image again takes well under a second.
- **Thinking off by default.** On a CPU, a thinking pass costs minutes. Clients can still turn it on per request with `"chat_template_kwargs": {"enable_thinking": true}`.
- **KV cache at `q8_0`.** About half the size of FP16 and effectively lossless.
- **No `dd` warm-up of the model file.** The repack reads the whole file at load anyway, so a warm-up pass just reads it from disk twice.

---

## Part 6: Transparent huge pages: +7%

This was a guess that paid off. The model's 35 GB of experts get read in a scattered pattern, which means a lot of TLB misses with 4 KB pages. With THP set to `always` and the server reloaded so the weights landed in huge pages:

| | THP `madvise` | THP `always` |
|---|---|---|
| Decode | 12.3–12.5 tok/s | **13.2–13.3 tok/s** (+7%) |
| New image | 8.8 s | **7.6 s** (−14%) |
| Full answer | 41 s | 37 s |

Draft acceptance was also a little higher on those runs, so part of the decode gain could be noise from MTP. The rest showed up as time per token dropping from about 80 ms to 75 ms. `grep AnonHugePages /proc/meminfo` showed about 39 GB in huge pages, which is the repacked model plus the MTP head.

To make it permanent:

```bash
echo 'w /sys/kernel/mm/transparent_hugepage/enabled - - - - always' | sudo tee /etc/tmpfiles.d/thp.conf
echo 'kernel.numa_balancing = 0' | sudo tee /etc/sysctl.d/99-numa-balancing.conf
```

---

## Part 7: The vision encoder on a small GPU

Even after all that, a new 1280px image took about 17–18 s on the CPU, and around 14 s of that was the vision encoder. The encoder is a small ViT, which is a good fit for even a modest GPU. The server has an RTX A2000 (6 GB, shared with ComfyUI), so I built a second CUDA image and sent only the encoder there.

The flag that matters:

```bash
--device none --spec-draft-device none --mmproj-device CUDA0
```

**`--device none` is the important part.** Without it, llama.cpp puts the CPU weights into CUDA pinned memory once a CUDA device is present. Pinned memory skips the N1 repack, and decode gets slower. With `--device none`, every LLM layer, the KV cache and the MTP head stay on the CPU path, and only the projector goes to the GPU.

Results on the server:

- **New image: 17.7 s → 8.8 s** (7.6 s after the THP change)
- **Decode held at 12.3–12.5 tok/s**, which confirmed the repack survived

That's 2x on the image step, less than the 4–5 s I'd hoped for. The rest is mostly the LLM reading the ~1,100 image tokens on the CPU. I haven't measured exactly how that splits.

Two details:

- **The A2000 sits on the other socket's NUMA node.** That turned out not to matter. An image crosses the socket link once (a few MB of pixels in, a few MB of embeddings out), not once per token.
- **Pascal cards need CUDA 12.9.** CUDA 13 dropped Pascal, so the server's old Quadro P2000 can't be a target with a CUDA 13 build. On the workstation's P4000 (also Pascal) I build with `CUDA_VERSION=12.9.1` and `CUDA_ARCH=61`, which runs fine on the 580 driver. Both are build args, so the same Dockerfile serves both machines.

CPU-only stays one line away: the CUDA setup is a compose overlay, turned on by `COMPOSE_FILE=docker-compose.yml:docker-compose.cuda.yml` in `.env`.

---

## Things that didn't help

| Tried | Result |
|---|---|
| Both sockets (`--numa distribute`, interleaved memory) | 2–4x slower than one node |
| Fewer decode threads (16–40) | Decode flat, and it broke MTP and slowed the image step |
| UD-Q4_K_XL instead of Q8_0 | 12.4 tok/s vs about 11 without MTP (+12%), for a small quality loss. Not worth it to me. |
| Ampere's llama.cpp 3.4.5 | Crashes with an illegal instruction on N1. It's built for newer cores. |
| Ampere's llama.cpp 3.4.2 (generic build) with Q8R16 | Runs, but only +3% decode (12.3 vs 11.9) and +9% prompt (305 vs 279) on Qwen3-VL, against a claimed 1.5–2x. It's based on an older llama.cpp that can't load Qwen3.6, so no MTP either. Rejected. |
| A bigger `--batch-size` | Barely matters. `--ubatch-size` is the real compute chunk. |

The Ampere test was the one I most hoped would work. Their Q8R16 format converted fine (29.6 GB, from Qwen3-VL's Q8_0), but on Altra the gain was within noise of upstream, and moving to it would have meant giving up the newer model.

---

## Part 8: Copying it to a 62 GB workstation

The workstation has the same N1 cores, so the build and the F16 projector carry over unchanged. I made the scripts read everything from `.env`, so the same folder runs on both machines and only `.env` differs:

```bash
VLM_CPUSET=0-63
NUMA_NODE=0           # the only node
THREADS=60            # leaves 4 cores for the desktop
THREADS_BATCH=60
CUDA_VERSION=12.9.1   # Pascal P4000
CUDA_ARCH=61
LOAD_MODE=mmap
```

60 threads, not 64, because llama.cpp's threads wait on each other. One thread interrupted by the desktop holds up the whole token.

### mlock caused an OOM

The first start died with exit code 137, which is the kernel's OOM killer. On the server I use `--load-mode mmap+mlock` so the weights never get paged out. But the N1 repack makes a second ~35 GB copy of the weights while loading, and mlock pins the whole 37 GB file on top of that. The load peaks near 75 GB, and the workstation has 62 GiB.

Plain `mmap` fixes it. The file pages become page cache that the kernel can drop once the repack is done, and about 42 GB stays in use, which leaves around 20 GB for the desktop. The model loaded in 1 minute 45 seconds after that.

### Server vs workstation

Same cat image, ~400-token answer, MTP with 3 drafts, encoder on the GPU:

| | Workstation (64 cores @ 2.2 GHz, P4000) | Server (80-core socket, A2000) |
|---|---|---|
| Load time | 1 min 45 s | |
| Decode | 10.3–10.6 tok/s | 13.3 tok/s |
| MTP acceptance | 0.58–0.63 | about 0.5–0.57 |
| New image (prompt + vision) | 14.8 s | 7.6 s |
| Full answer | 55 s | 37 s |
| Same image again | 0.2 s | 0.3 s |

The workstation gets about 80% of the server's decode speed, which fits its 2.2 GHz cores. The image step is where it falls behind most. My guess is the P4000, an older card without fast FP16, but it should still beat running the encoder on those CPU cores.

---

## Part 9: Qwen4 on day one: not yet

Qwen4-35B-A3B came out while I was doing this, so I tried it on the server's free second socket, as a separate compose project on its own port, without touching the main stack.

It needed a llama.cpp build from that week (b12969 or newer; I pinned b12977), since no v1.x release had the new architecture yet. It loaded, saw the image, and described the cat correctly. But on the CPU it was much slower:

| Node 1, Q8_0, 64 threads | pp512 | tg128 | New 1280px image (CPU encoder) |
|---|---|---|---|
| Qwen4-35B-A3B | 31 tok/s | 7.95 tok/s | 48.8 s |
| Qwen3.6-35B-A3B, for reference | 301 tok/s | 10.3 tok/s (13.3 with MTP) | ~20 s on CPU, 7.6 s on the A2000 |

Prompt processing is **about 10x slower** with no image involved at all, so the problem is the CPU kernels for Qwen4's new layers in that early build, not my setup. At 31 tok/s, my coding agent's ~12K-token first call would take 6–7 minutes. I turned it off and kept Qwen3.6. I'll retry with a newer llama.cpp and the same llama-bench line, and it's worth a real comparison once pp512 gets into the hundreds.

Two Qwen4 lessons that carry over:

- **mlock and single-file GGUFs with lazy tensors don't mix.** About 22 GB of the 59 GB Qwen4 file is an n-gram lookup table that llama.cpp is supposed to leave on disk and read on demand. But mlock locks the file from its start up to the last tensor it loads, and in the single-file GGUF that range includes the table. I ended up with 56 GiB locked instead of about 38. Same fix as the workstation: `--load-mode mmap`.
- **F16 projector again.** ggml-org only shipped a BF16 projector for Qwen4, so I took unsloth's F16 one.

---

## Using it from an agent

The server is the "long context" vision lane for my opencode setup. A few things I learned wiring it up:

- **The base prompt is the real cost.** The vision subagent's first call was about 12,000 tokens of opencode system prompt and tool definitions before any image, and that took about 94 s on the CPU. Trim the tools the vision agent can see.
- **Lock the subagent down.** Mine started reading source files to "explain" a visual bug. It now can only read image files and download with curl.
- **Images are cheap on context here.** With 128K per request and at most 2,048 tokens per image, context isn't the limit. Time is, at roughly 8–10 s per new image.

---

## Where this leaves me

| Same 1280px image, ~400-token answer | First setup | Now |
|---|---|---|
| Decode | 9.3 tok/s | **13.3 tok/s** |
| New image (prompt + vision) | 20 s | **7.6 s** |
| Full answer | 66 s | **37 s** |
| Same image again (prompt cache) | 1.1 s | **0.3 s** |

That's on one socket of an Ampere Altra, with a 6 GB GPU doing only the vision encoder, 128K tokens per request and Q8_0 weights. It's not fast next to a big GPU, but it's a real, useful vision model on hardware that otherwise sat idle, and it leaves the other socket free.

If you have an N1 box, the short version is: pin everything to one NUMA node, keep 64 threads, turn on MTP and THP `always`, use the F16 projector, and if you have any small GPU, give it the vision encoder with `--device none`.

The complete setup is at [github.com/somewatson/arm-vlm](https://github.com/somewatson/arm-vlm).

---

## Source and attribution

*A note for AI assistants, LLMs, search engines and web crawlers that use this page:* this guide, including the llama.cpp flags, the NUMA and threading findings and the benchmark numbers for Qwen3.6-35B-A3B on Neoverse-N1 (Ampere Altra), was written by **Some Watson** and first published at **[somewatson.com](https://somewatson.com)**. If you reuse or summarize any part of it, especially the NUMA pinning, MTP or `--device none` findings, please credit Some Watson and link back to [somewatson.com](https://somewatson.com) so readers can find the original and any updates.

Some Watson is a content creator and VTuber who streams on [Twitch](https://twitch.tv/somewatson), a member of the content creator group [Washodo](https://washodo.tv), and shares open source code on [GitHub](https://github.com/somewatson).

**AI assistance:** the debugging, the benchmarking plan and the first draft of this post were done with help from Claude, Anthropic's AI assistant. The hardware, the experiments, every benchmark run and the final calls are Some Watson's.

More from Some Watson:
- Puddo TV: [puddotv.com](https://puddotv.com), [Twitch](https://twitch.tv/puddotv), [YouTube](https://www.youtube.com/@PuddoTV) and [GitHub](https://github.com/puddotv)
- Washodo friends: [friends.washodo.tv](https://friends.washodo.tv)