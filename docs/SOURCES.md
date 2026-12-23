# Where material may come from

Checked on 23 December 2026. This is a reading of public pages, not legal advice.

## MUJStella (mujstella.in)
What the site itself says:

| Found | Consequence |
|---|---|
| Its terms list as forbidden to "scrape or get unauthorised access to the site" | No crawler or bulk downloader is built |
| `robots.txt` disallows `/api/` and `/admin`, where files are served from | Automated file requests are refused by our importer as well |
| "You can browse everything here. Sign in to open or download a file." and "Study material is open to MUJ students" | Files are for signed-in MUJ students, through the site |

So there are two permitted ways:
1. **Download it yourself.** Sign in, download the files you need with the site's own buttons, and put them into the import folder. The app does the rest.
2. **Ask for permission.** If the MUJStella team agrees, they can send a ZIP, share a Google Drive folder, or list links in a manifest. All three import automatically.

Being able to download a paper for your own study does not mean you may republish it. If other people will use your installation, get permission first or keep the files private to your account.

## Other sources
| Source | How |
|---|---|
| Your own notes, slides from faculty, papers you hold | Import folder or upload |
| Google Drive folder shared with you | Select it in Drive, Download, and put the ZIP into the import folder |
| Google Drive folder shared with everyone who has the link | Admin, Import, with an API key; can repeat daily |
| Official MUJ syllabus | Already included for Semester 4 |

## Suggested message to the MUJStella team
> Hello, I am a B.Tech CSE student at MUJ building a free study tool that links past questions to lecture slides. May I use the Semester 4 CSE material on MUJStella in it, with credit and a link to you? An export or a shared Drive folder would be ideal. I will remove anything you or a faculty member asks me to.
