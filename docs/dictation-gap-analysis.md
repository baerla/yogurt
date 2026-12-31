# Dictation: gap analysis against Handy

[Handy](https://github.com/cjpais/Handy) is an MIT-licensed speech-to-text app. This compares its core dictation path (shortcut, recording, transcription, cleanup, delivery and feedback) with Yogurt's, and designs the two things to adopt. Terms are defined in [GLOSSARY.md](../GLOSSARY.md).

Based on reading both codebases (Handy at `cbde284e`); the apps themselves were not driven. Measurements are limited to the speech models (next section) and the Cleanup models. Handy's hotkey and recorder libraries were not available to read.

## Why Handy works well (checked on one installation)

**No AI rewrite is involved.** Post-processing is switched off in this installation and had never run. The text comes from the speech model and fixed rules.

| Step | Handy here | Yogurt | Effect |
|---|---|---|---|
| Speech model | Parakeet Ultra (Q8) on `transcribe.cpp` 0.6.0 | Parakeet v3 (Q8) on `parakeet-server` | Same text on 4 of 5 recordings, 2 words apart on the fifth |
| Fillers | Universal list, plus German `äh ähm` and English `um ah eh` by language | English only | Yogurt leaves `Ähm`, `äh` and `Hmm` in German text (run through `cleanSpoken`) |
| Custom words | Sent to the model as vocabulary (Ultra reports support) | Parakeet takes none; fixed afterwards by spelling rules | Not compared |
| Microphone | No noise suppression or gain control in the code read; `handy-recorder` not available | `noiseSuppression` and `autoGainControl` on | Not measured; worth an A/B test |
| Silence | Removed before the model sees it | Kept | Not measured |
| Long audio | Chunks of about 30 s, cut with Silero | Passes of up to 15 s, cut at quiet points | Not exercised: all recordings were 20 s or less |

The recording comparison ran both models on 5 recordings Handy had saved (9–20 s each), after Handy's silence removal. It says nothing about Yogurt's microphone processing, noisy audio or long dictations, and compares words, not capitals.

Yogurt already depends on `transcribe-cpp` 0.6.0 (for Cohere), so it could run Parakeet Ultra without a new engine, which would also open up vocabulary for custom words.

**What this means for Cleanup:** punctuation and capitals already come from the speech model, and fillers can be handled by rules. What a language model would add is mainly self-corrections and spoken numbers that the speech model leaves as words.

### Fixed since this comparison

- **German fillers.** `äh`, `ähm`, `hmm` and similar now come out whatever the language (`app/src/shared/cleanRead.ts`). This also applies to a meeting's Clean read. The `Fillers` row above describes the earlier state.
- **Wrong punctuation in long Dictations.** A take over 15 s was cut into parts read in isolation, which put full stops and capitals mid-sentence and could lose a word's ending. Each part is now read with 2 s of audio either side (`parakeetReads` in `app/src/main/asr/parakeet.ts`). Checked with computer-generated German and English speech, not a real voice.
- **Spaces around pasted text.** Text is pasted without leading or trailing spaces or line breaks, so two Dictations in a row have no space between them unless the person or the app adds one.
- **Sending.** A new setting, off by default, presses Enter after pasting.

## Adopt 1: transcribe long Dictations while the person speaks

### Gap

Yogurt reads the whole Dictation after it ends (`read` in `app/src/main/dictation/session.ts`), so the wait grows with its length. Handy cuts at pauses and decodes each piece during recording (target 30 s, max 40 s, min 5 s), and reads the whole recording again if the pieces do not add up to it.

The only timing in Yogurt is a code comment: about 0.3 s for 10 s of speech with Parakeet on an M-series Mac. Measure Whisper and slower computers before and after.

### Design

- Cut the Dictation into Sections at pauses while it is being recorded. Transcribe each one when it closes. After the person stops, only the last one is left.
- A Section is at most 15 s for Parakeet (`PARAKEET_MAX_PASS_S`), which drops sentences on longer audio.
- **Sections must cover every sample.** `chunker` in `app/src/main/asr/chunker.ts` trims quiet and drops faint chunks, which suits meetings but could lose soft words here. Reuse its loudness measure and cut points, not the chunks it emits.
- **No tiny Sections.** Parakeet reads a short fragment as nothing or as made-up words (see `parakeetPasses`). Close a Section only once it has about 6 s of audio, and if the last one is shorter, read it again together with the one before.
- Keep the speech check (`hasSpeech`) per Section, so noise is not transcribed.
- The start sound has to be removed from the first Section before that Section is read.
- Section reads go ahead of the live-words quick readings, since the speech server reads one thing at a time.
- During a meeting, keep borrowing the meeting's speech servers without restarting them.
- If any Section fails, read the whole recording once, as today.
- A short Dictation is one Section and behaves as it does now. The 10-minute limit stays.

This applies whether or not Cleanup is on.

## Adopt 2: Cleanup

### Gap

Yogurt has a Clean read (fixed rules for fillers and stutters) and the Dictionary, but no language model in dictation. Handy offers optional post-processing on a second shortcut, through a provider the person configures (OpenAI by default, no model preselected; also Ollama-style endpoints and, on Apple Silicon, Apple Intelligence). It ships no cleanup model of its own.

### Behaviour

- A setting, off by default. When on, it applies to every Dictation.
- It corrects punctuation, self-corrections, spoken numbers and fillers. It keeps the speaker's words, their order and their language.
- It runs only on the device ([ADR 0001](adr/0001-cleanup-stays-on-device.md)).
- If it is too slow, fails or is rejected by the safeguard (below), the unrewritten transcript is delivered.
- History keeps both versions. Text delivered to a password field is still never kept.
- During a meeting it runs where memory allows and is skipped on small Macs.

### Model

1. Apple Intelligence where it is available (Apple Silicon, a recent enough macOS, turned on by the person). Yogurt has no bridge to it yet; Handy's is in `src-tauri/swift/apple_intelligence.swift`.
2. Otherwise a small model downloaded when the setting is turned on. Qwen3 1.7B (1.8 GB, already in `catalog/catalog.json`) is the first candidate.

If Apple Intelligence does not support the spoken language, deliver the unrewritten transcript. Do not download a second model for it.

### First model test (31 December 2026)

18 made-up transcripts (9 English, 9 German: fillers, self-corrections, numbers, dictated questions, dictated instructions, one long unpunctuated passage each), temperature 0, on an M5 Max with 48 GB and macOS 27.3. Two prompts: rules only, and rules plus three examples. These are typed imitations, not speech model output, and one run each.

| | Apple Intelligence | Qwen3 1.7B (Q8) |
|---|---|---|
| Time, short input | 0.2–1.5 s | 0.1–0.4 s on GPU, 0.4–0.8 s CPU only |
| Time, long passage | 1.5–2 s | 0.5–0.7 s on GPU, about 1.8 s CPU only |
| Self-corrections (short cases) | All 4 resolved | 1 of 4 at best |
| German numbers, fillers | Mostly done | Left as spoken |
| Failures | With examples: obeyed a German instruction (wrote a poem), refused an English one, translated one German case into English | Returned most input unchanged; translated the long German passage (rules only); obeyed an English instruction (with examples) |

- **Qwen3 1.7B is not good enough** with either prompt. The model for computers without Apple Intelligence is open; Gemma 4 E2B (3.35 GB, in the catalog) is the next one to try. Until a model passes, Cleanup should only be offered where Apple Intelligence is available.
- **Apple Intelligence is usable but needs a safeguard.** With rules only it did not translate or obey anything, but left the long passages unpunctuated and kept some fillers. With examples it punctuated and cleaned far better, but produced the three failures above. In both long passages a self-correction was left partly or wholly unresolved.
- **Safeguard:** deliver the unrewritten transcript when more than about 20% of the output's words were not in the input (digits not counted). On these 36 Apple outputs this rejects the poem, the refusal and the translation, and nothing else. The threshold is fitted to this small set, and it does not catch dropped content, so also check for output that is much shorter than the input.

Still to measure: real speech model output, speed and memory on an 8 GB Mac and a Windows PC, and several runs per case. Qwen used 2.6 GB of process memory on GPU and 4.2 GB CPU only.

### Design

- Order: transcribe → Clean read → Cleanup → Dictionary. The Dictionary goes last so the model cannot undo the person's spellings.
- Clean up Section by Section as transcripts arrive. A Section here needs to be several sentences long, so it may join several transcription Sections. A correction cannot reach a Section already cleaned; this is accepted.
- **Do not send Cleanup through the notes queue** (`app/src/main/notes/queue.ts`). Nothing in it runs while someone is dictating, so a Cleanup job would wait for its own Dictation to end.
- The time limit should grow with the amount of text still to clean. Tune it from the measurements; start around 3 s for a short Dictation.
- Handy's default prompt (`default_post_process_prompts` in `src-tauri/src/settings.rs`) is a good start: it forbids paraphrasing, following instructions in the transcript and answering questions. It does **not** cover self-corrections, so that rule has to be added and tested. If the text is copied, credit Handy in `THIRD_PARTY_NOTICES.md`.
- A Dictation replaced by a newer one is typed only if ready within 2 s (`QUICK_MS`). Cleanup makes it more likely to go to Recent only; check this feels right.
- Update the dictation description in `docs/README.md`.

## Other gaps, ranked, not designed

| Rank | Gap | Handy | Yogurt |
|---|---|---|---|
| 1 | Microphone choice | Selectable device and channel, with fallback | Default input only; ignores the meeting microphone setting |
| 2 | Recovering a failed Dictation | Saves the audio; can retry | Audio is in memory only; one failed pass loses the text |
| 3 | Clipboard restore | Optional mode waits until the target has read the text | Fixed 500 ms |
| 4 | Apps where pasting fails | Can type the text directly or run a script | Paste or copy only |
| 5 | Silence inside a recording | Removed before transcription | Only checks that there was some speech |
| 6 | Cancelling after you stop | Possible during processing | Escape is ignored once finishing starts |

Also noticed in Yogurt, not from the comparison: when text is only copied, or the field is protected, the pill hides without saying so.

## Open

- Whether spoken punctuation ("comma", "period") becomes symbols. Handy's prompt does this.
- Where the small-computer line falls on Windows. The existing 28 GB rule is written for Macs.
