# LA Live Subtitles

Live translated subtitles for OBS, as a single web page. Nothing to install and no black window.

You speak English into your GoXLR. The page sends the sound to Deepgram (speech to text, EU servers), Claude translates each piece, and the translation is put on your OBS picture through OBS's own WebSocket server.

## Every class

Open the page in Chrome (or press a Stream Deck language button), pick the language, press Start. That's it. The four lights show Microphone, Listening, Translating and OBS; a red light says in plain words what to fix.

## Once only

1. Open the page, open Setup, paste the Deepgram and Anthropic keys, press Save. They stay in Chrome on that computer.
2. In OBS: Tools, WebSocket Server Settings, tick Enable WebSocket server. Untick Enable Authentication, or paste the Server Password into Setup.
3. If Chrome asks whether the page may access other apps and devices on this computer, choose Allow. That is how it reaches OBS.

The page adds a browser source called **LA Subtitles** to every OBS scene by itself and keeps it on top.

## Stream Deck

The page's Stream Deck section lists a link per language (System › Website action). For on/off, use the OBS plugin's Source Visibility action on **LA Subtitles**: hiding it pauses the subtitles, showing it starts them.

## Changing languages, glossary or key terms

Edit `settings-data.js`.
