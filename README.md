# LA Live Subtitles

Live translated subtitles for OBS. You speak English; Deepgram transcribes, Claude (Haiku 5.5, default) or DeepL translates each sentence using your glossary, and the translation appears at the bottom of your OBS picture.

## Install on Windows

Option 1, no Git needed: on this page click the green Code button, then Download ZIP. Extract the zip somewhere permanent, such as Documents\LA Live Subtitles.

Option 2, with Git installed: open a terminal in Documents and run

    git clone https://github.com/russellpauluk/la-live-subtitles.git "LA Live Subtitles"

To update later, run `git pull` inside that folder (or download the ZIP again and copy your glossary.csv across).

Then follow READ ME FIRST.txt in the folder: install Node.js once, double-click Start Live Subtitles.bat (it installs the Claude library on first run), paste your Deepgram and Anthropic keys, and add http://localhost:8787/overlay as a Browser source in OBS.

Your API keys are saved in config.json, which is excluded from Git so it never reaches GitHub.
