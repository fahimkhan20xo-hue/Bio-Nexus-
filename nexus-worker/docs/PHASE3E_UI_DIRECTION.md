# Android AI screen: design direction (Phase 3E)

**First version written: see ANDROID.md.** Everything below was followed except what is listed under "Not covered yet" there.

Reference: the owner's screenshots of a Gemini-style chat (home screen and side menu). Taken as a reference for the feel, not copied.
Goal: clean, minimal, distraction-free, premium; BioNexus's own emerald identity; nothing that is not needed.

## What the reference does (read from the screenshots)
- **Home:** pure black, with a faint deep glow rising from the bottom edge. One small multi-colour four-point star in the middle, a large light greeting under it. Three suggestions as plain rows (thin line icon + text), **no cards, no borders**. A small "Chat / Task" switch. At the bottom a dark rounded input pill: "+" on the left, placeholder text, a microphone, and one round filled accent button.
- **Top bar:** menu, a title with a dropdown, a new-chat icon, an accent "Upgrade" pill, the avatar.
- **Side menu:** a plain text list, small grey section labels, the chat history as plain titles, and a floating "Chat" pill with a settings button at the bottom.

## Nexus AI (what we take, what we leave)
| Part | Nexus AI |
|---|---|
| Background | clean dark, with a very faint emerald glow at the bottom |
| Centre | a small emerald-gradient sparkle (leaf-star), greeting "Hi, what shall we explore today?" and the Bengali equivalent. No name unless the app knows it |
| Suggestions | 3 plain rows, no cards: two general biology prompts, and on a species page a third "Tell me about the {species}" |
| Input | the same dark pill: text field and one round emerald send button. No "+", no microphone, no Chat/Task switch in version 1 |
| Top bar | back arrow, title "Nexus AI", a quiet chip "12 left today", new-chat icon. No avatar, no upgrade pill |
| Side menu | none in version 1 (history is not stored on the server) |
| AI answers | full-width plain text, user messages in a dark right-aligned bubble. Small grey line under each AI answer: "AI can make mistakes. Please verify important information." (Bengali too) |
| Consent | one bottom sheet before the first AI answer, text from `GET /v1/consent`, shown again only when the version changes |
| When AI cannot answer | whenever the server says `fallback: true` the app shows the offline Nexus answer, with one quiet line "AI is not available right now" |
| Quota | the "left today" chip comes from `remaining`; at 0 the input shows when it resets, the offline Nexus keeps working |

## Rules for the Android work
- No secret in the app; the app only knows the Worker URL.
- AI is off by default in Settings and only starts after consent.
- Nothing about a person is stored on the server; the consent choice and chat stay on the phone.
- Built after the backend is accepted; the Flutter code cannot be compiled by the assistant, so it is delivered for the existing GitHub build.
