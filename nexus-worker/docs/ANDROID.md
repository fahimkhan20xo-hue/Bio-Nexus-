# Android: one Nexus chat (offline + AI together)

**Status: written, NOT compiled.** The assistant has no Flutter or Dart here, so the Dart code was read through carefully
(brackets balanced, two typos and several compile risks found by reading were fixed). The first GitHub build is the real compile test.
If it fails, send the error lines.

## What the user sees now: ONE chat
The floating bubble opens one chat window. There is no separate AI page and no "AI" button any more.
The chat decides by itself who answers (`_submit` in `lib/nexus.dart`):
| the question is... | who answers |
|---|---|
| about the app itself (settings, flashcards, updates, greetings...) and the offline knowledge base is confident (score 3.0 or more, not a biology entry) | the **offline Nexus**, instantly, and it does not use a daily AI answer |
| anything else, AI switched on at the server, not turned off by the user, notice accepted | the **AI** |
| anything else, AI not available, or the user said "Not now" this session | the **offline Nexus** |
| the AI fails, is slow, busy or out of its daily answers | the **offline Nexus**, with one quiet line saying so |
The header says which mode is live: "AI on · offline help included" or "Offline · works without internet". Every answer is labelled AI or Offline.
Chips and actions of the offline Nexus (open Flashcards, open a species, switch tab) work exactly as before.

## Files (upload to `lib/`)
| file | change |
|---|---|
| `nexus_ui.dart` | **new**: draws an answer, with real tables (they scroll sideways) and select/copy |
| `nexus.dart` | the bubble (3 states), the host (safe zone, fade, smoother open/close), the controller (AI routing, fallback), the chat window (redesigned). Engine, knowledge base, hooks and storage are untouched |
| `nexus_ai.dart` | the AI client as before, plus a reusable notice sheet and the "Not now" memory. `NexusAiPage` is no longer opened by anything (it can be deleted later) |
`main.dart`, `whats_new.dart` and the packages are unchanged.

## The bubble
- Same star (`auto_awesome`) and colours.
- **Idle: completely still** (no animation running at all: before this it animated all the time). **Thinking: a subtle pulse. Responding: a soft glow** for about 1.4 s. Nothing animates when "visual effects" are off or the phone's "remove animations" is on. The glow has a fixed blur and only its opacity changes (cheap on slow phones).
- Kept out of the way: at least 72 px below the top (app bar buttons), 96 px above the bottom (navigation bar), 8 px from the side edges, so it is never cut off. These numbers were read from one screenshot and may need a small tune.
- Rests at 82% opacity, full when touched or busy, and fades out while the chat opens and back in when it closes.

## The chat window
Drag handle; header with the star (it shows the same three states), live status, "N left" chip when AI is on, a menu (New chat, Turn AI on/off) and close; AI answers as plain full-width text, your messages in a soft emerald bubble; follow-up chips under an AI answer (Explain it simply, Give an example, Quiz me); a copy button on every answer; a scroll-to-bottom button; the same pill input as the AI page. It follows the app's light/dark theme. History is kept as before (last 40 messages, on the phone only); AI answers are remembered as AI answers.
The sheet opens in 340 ms and closes in 240 ms with an ease curve.

## Fixed from the first phone test
- Markdown **tables** were shown as rows of `|` bars: now real tables.
- `$g$`, `$n$`, `$N$` showed the dollar signs: the Worker cleaner now drops them.
- The AI spoke formally ("আপনি") to a student who wrote "তুমি": the prompt now asks for "তুমি", Bengali always in Bengali script, plain text, tables of at most 4 columns, no LaTeX.
- The offline Nexus still said "online AI will come later": reworded.

## Not built (deliberately)
Microphone, share, "regenerate", thumbs up/down (no place on the server to send them to), a setting to force a reply language, a list of old chats. All of them can be added; the chat history is on the phone, one conversation.

## The address
`kNexusApi` (top of `nexus_ai.dart`) points at staging. When production is approved and deployed, change that one line.

## Testing AI on your phone
`run-staging-ai-window` (minutes 20): AI is on in staging for that time, then off again, verified. It also deploys the current Worker code, so the new prompt and cleaner come with it.
