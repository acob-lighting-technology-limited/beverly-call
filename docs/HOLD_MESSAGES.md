# Hold messages

A caller is held when everyone who speaks their language is busy, for up to two minutes. The phone network then plays one file on repeat, so reassurance during the wait has to be recorded into that file. Nothing needs changing in code.

## Files
| File | Played | Content |
|---|---|---|
| `<lang>/waiting.mp3` | Once, before the hold starts | "All of our agents are on other calls. Please hold. If you have to hang up, we will call you back." |
| `<lang>/queue.mp3` | On repeat while holding | Licensed hold music, with the line below about every 30 seconds. |

Line for the hold loop: "Thank you for waiting. We are still finding someone to help you. If you have to hang up, we will call you back."

`<lang>` is `en`, `ha`, `yo`, `ig` or `pcm`. Have a native speaker translate and record each language. Until a `waiting` file exists, English callers hear the text read aloud, and other languages hear their `hold` recording if there is one.

## Turning them on
Put the files under the folder in `PROMPT_AUDIO_URL` and add each to `PROMPT_AUDIO_FILES`, for example `en/waiting,en/queue`. Keep the entries already listed. Then redeploy and make a test call.
