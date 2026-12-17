# 🔑 API Configuration

DVinyl uses external services to fetch metadata, cover art and, for music, market values. You only
need the keys for the media types you actually plan to use, and **every key is free**.

| Media type | Service | Environment variable | Needed if you collect |
| :--------- | :------ | :------------------- | :-------------------- |
| Music | Discogs | `DISCOGS_TOKEN` | Vinyls, CDs, cassettes |
| Books | Hardcover | `HARDCOVER_API_KEY` | Books, manga, comics |
| Movies | TMDB | `TMDB_API_KEY` | Blu-ray, 4K, DVD, VHS |
| Games | IGDB (Twitch) | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | Video games |
| Games | ScreenScraper (optional) | Built into the official image; optionally `SCREENSCRAPER_USER`, `SCREENSCRAPER_PASSWORD` | Retro, arcade and MS-DOS games |
| LEGO | Rebrickable | `REBRICKABLE_API_KEY` | LEGO sets |
| Board games | BoardGameGeek | `BGG_API_KEY` | Board games |

Any media type whose key is missing simply stays disabled in the admin panel until you provide it.
Where a key goes depends on how DVinyl runs:

- **Docker Compose**: in the `.env` file your `docker-compose.yml` loads with `env_file:`, or in its
  `environment:` block (see [Docker](./docker.md)), then `docker compose up -d`.
- **Unraid**: in the app template. Click **Edit** on the DVinyl container, then **Show more
  settings**, paste the key in its field (for example **TMDB API Key**) and click **Apply**.
- **From source**: in the `.env` file at the root of the project, then restart DVinyl.

> [!IMPORTANT]
> Inside a container, DVinyl never reads a `.env` file. A `.env` created in `/app` is ignored, and
> it is wiped by the next update anyway. Keys always come from the container's own settings.

The steps below say "your `.env`" for short: on Unraid, read "the template field of that name".

A media type can look things up in more than one service, and it is usable as soon as **one** of
them is configured. The admin panel lists them per module, behind the ⚙ button: each line says what
the service answers (search, images, or both) and which variable it is still waiting for. Some are
picture-only and need no key at all, so cover art keeps working on an instance that configured
nothing: Open Library for books, iTunes for music and games. Games also uses TMDB for extra artwork
if `TMDB_API_KEY` happens to be set, and quietly skips it otherwise.

The eight trading-card-game plugins (Pokémon, Magic: The Gathering, Yu-Gi-Oh!, One Piece, Lorcana,
Star Wars: Unlimited, Digimon, Flesh and Blood) need **no key at all**, see
[Trading card games](#-trading-card-games-no-key-needed) below.

For optional AI-assisted import (text, photo, or barcode fallback), see the [AI Assist guide](./ai.md):
it is not tied to one media type and runs across the whole collection.

## 🎵 Discogs (Music)

Used for album metadata, tracklists and market value.

1. Log in to [Discogs.com](https://www.discogs.com/).
2. Go to **Settings > Developers**.
3. Click **Generate new token**.
4. Copy the token into your `.env` as `DISCOGS_TOKEN`.

## 📚 Hardcover (Books)

Used for book metadata and covers.

1. Create an account on the [Hardcover website](https://hardcover.app/).
2. Open the [API section](https://hardcover.app/account/api)
3. Click **+ New API Key**
4. Choose a name (e.g. *DVinyl*) and expiration date
5. Use *Start from preset* and select *E-reader/Sync client*
6. Click **Create Key**
7. Copy your **token**
8. Paste it into your `.env` as `HARDCOVER_API_KEY`.

## 📀 TMDB (Movies)

Used for movie metadata and posters.

1. Create an account on [The Movie Database](https://www.themoviedb.org/).
2. On [this page](https://www.themoviedb.org/settings/api), copy either the **API Key** or the **API Read
   Access Token** (the long one starting with `eyJ`). Both work.
3. Paste it into your `.env` as `TMDB_API_KEY`.

## 🎮 IGDB (Games)

Used for video game metadata and covers. IGDB is powered by Twitch, so you create the credentials in
the Twitch developer console.

1. Go to the [Twitch Developer Console](https://dev.twitch.tv/console/apps) and log in (2FA
   required).
2. Click **Register Your Application**.
3. Name it "DVinyl", set the OAuth Redirect URL to `https://localhost`, and set the category to
   **Application Integration**.
4. Once created, copy the **Client ID**.
5. Click **New Secret** to generate a **Client Secret**.
6. Paste both into your `.env` as `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`.

## 🕹️ ScreenScraper (Games, optional)

A second source for video games, next to IGDB: [ScreenScraper](https://www.screenscraper.fr/)
documents retro consoles, arcade and MS-DOS games far better. Once it is configured, the games
add page offers a choice between the two, and the admin panel sets which one comes first.

ScreenScraper asks for two pairs of credentials:

- **The developer pair** (`SCREENSCRAPER_DEV_ID`, `SCREENSCRAPER_DEV_PASSWORD`) identifies the
  software. The official Docker image already carries DVinyl's own, so there is nothing to set.
  Only a build of your own (from source, or a fork) needs a pair, which ScreenScraper issues on
  its [developer forum](https://www.screenscraper.fr/forumsujets.php?frub=12&numpage=0). A pair
  set in `.env` always takes precedence over the built-in one.
- **Your member account** (`SCREENSCRAPER_USER`, `SCREENSCRAPER_PASSWORD`) is optional: it is the
  login of a free [screenscraper.fr](https://www.screenscraper.fr/) account. ScreenScraper counts
  its quotas per member, so without one every lookup draws on the smallest allowance there is.
  Set it as soon as you use the source for more than a few games. The 3D game boxes need it:
  the background lookup of their prints only runs on a member account, and stops at 70 % of the
  day's quota so searches and imports keep the rest. Without it, games show a box built on
  their cover.

ScreenScraper is slow: a search across every system takes up to a minute, one within a single
system a few seconds. The add page therefore offers a platform list while ScreenScraper is the
source picked, and remembers the last one chosen. A CSV import that fills its rows in from
ScreenScraper looks each game up in the system its platform names, so give the rows a platform
(a column, or the importer's default platform).

DVinyl keeps within the quota ScreenScraper reports (requests per day, requests at once) and stops
asking once the day's allowance is spent. Covers are copied into your instance when you add a game,
so browsing your collection never counts against it.

## 🧱 Rebrickable (LEGO)

Used for LEGO set metadata, themes, piece counts and covers.

1. Create a free account on [Rebrickable](https://rebrickable.com/).
2. Open the [API settings page](https://rebrickable.com/api/) and copy your **API key** (generate
   one if you do not have it yet).
3. Paste it into your `.env` as `REBRICKABLE_API_KEY`.

## 🃏 Trading card games (no key needed)

All eight TCG plugins use free, keyless public APIs: there is nothing to add to your `.env`.
Just enable the ones you want per collection from the admin panel and they work immediately:

| Plugin | Source |
| :----- | :----- |
| Pokémon | [TCGdex](https://www.tcgdex.net/) |
| Magic: The Gathering | [Scryfall](https://scryfall.com/) |
| Yu-Gi-Oh! | [YGOPRODeck](https://ygoprodeck.com/) |
| One Piece | [optcgapi.com](https://www.optcgapi.com/) |
| Lorcana | [Lorcana API](https://lorcana-api.com/) |
| Star Wars: Unlimited | [SWU-DB](https://www.swu-db.com/) |
| Digimon | [DigimonCard.io](https://digimoncard.io/) |
| Flesh and Blood | [goagain.dev](https://goagain.dev/) |

Pokémon cards are searched and filled in in the collection's *Language of fetched information*
(each member's own by default), then in English for a card that language does not have.

> [!NOTE]
> These are community-run, best-effort sources: card coverage can lag behind the very newest
> set releases. If a search comes up empty for a card you know exists, "Add manually" still works.

## 🎲 BoardGameGeek (Board games)

Used for board game metadata, designers, publishers and covers, and for the marketplace prices
behind the collection estimate. Since July 2025 BGG requires a registered application token for
every XML API request (unauthenticated calls now fail with 401).

1. Read [Using the XML API](https://boardgamegeek.com/using_the_xml_api) and the
   [registration thread](https://boardgamegeek.com/thread/3525319/registration-to-use-the-xml-api-and-obtain-soon-to)
   for BGG's current registration process.
2. Register your application and obtain an application token.
   > [!NOTE]
   > BGG approves these by hand, so it can take up to 7 days to get your token. Apply before you
   > need it.
3. Paste it into your `.env` as `BGG_API_KEY`.

---

> [!WARNING]
> Never commit your `.env` file. It holds sensitive credentials that must stay private.

[← Back to the README](../README.md)
