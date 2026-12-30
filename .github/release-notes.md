## Downloads

| For | File | The first time |
|---|---|---|
| Mac with Apple Silicon, macOS 13 or later | Voices-{version}-arm64.dmg | Voices isn't notarized by Apple yet: open it once from **System Settings → Privacy & Security → Open Anyway**. |
| Windows, most PCs | Voices-Setup-{version}-x64.exe | Voices isn't code-signed yet: on "Windows protected your PC", choose **More info → Run anyway**. |
| Windows on ARM | Voices-Setup-{version}-arm64.exe | The same. Voices-Setup-{version}.exe holds both and installs the right one. |
| Ubuntu 22.04 or later, most PCs | Voices-{version}-amd64.deb | In the folder it was downloaded to, run **sudo apt install ./Voices-{version}-amd64.deb**, then open Voices from the apps list. |
| Ubuntu on ARM | Voices-{version}-arm64.deb | The same, with this file's name. |
| A server (the web version) | Voices-Web-{version}.tar.gz, or the Docker image {image}:{version} | Unpack it and follow *Putting it on a VPS* in its README. To use the image instead of building one, set VOICES_IMAGE={image}:{version} in deploy/.env, then run docker compose pull voices and docker compose up -d. |

Transcription (about 1.5 GB) is installed from inside the app the first time it's needed.

Voices is made by [United Consulting Asia](https://www.unitedconsulting.asia/). See its [AI tools and consulting](https://www.unitedconsulting.asia/our-services/ai-services/).
