# 🤖 AI Assist

DVinyl can optionally use an AI model to help fill in metadata when you import items. This feature
is bring-your-own-key and completely optional: if you do not set it up, everything works the same
as before.

## What it can do

The AI assist helps in several ways:

- **Barcode fallback:** For the modules that turn a scanned barcode into a product name before
  searching (movies and video games), when that lookup does not recognize the digits, the AI is given the scanned number as plain text (never an image) and asked to identify
  the product. It is explicitly told never to invent a plausible-sounding title, and a low-confidence
  guess is discarded rather than shown to you. What the AI actually returns is not an item, but a
  better *search query*, and that query is then handed to your module's own provider (TMDB, IGDB),
  so the result you see and save still comes from that provider, exactly like a
  normal search.
- **Photo search:** On any add page, **Search with a photo** sits next to the barcode scanner.
  Take or pick a photo of the item (a cover, a spine, a box) and the AI reads what it is. The
  normal search then runs on that title and creator in your module's own provider, and you pick
  the right result as usual. Handy for anything without a usable barcode: older records, books
  printed before ISBNs, retro games. It uses the vision model.
- **Text import:** When you paste or upload text (a book review, a product description, an article
  snippet), the AI extracts the title, creator, year, and any other field your plugin declares, so
  you can add items without looking up each one.
- **Photo import:** Point a camera at a physical item (book cover, album art, game box) and the AI
  reads it, pulling out the same metadata as text import would.
- **Plugin drafting:** In the no-code plugin editor, describe a collection type in a sentence
  ("old glass Coca-Cola bottles") and the AI drafts a starting point (a name, an icon, a few
  custom fields and formats) for you to review and edit before saving. It never saves anything
  itself; the draft only fills in the same form you would otherwise fill in by hand.

## Off by default

The AI assist is disabled until you configure it. Photo search, text import, photo import and
plugin drafting stay fully in your control: nothing is analysed or generated until you take a photo,
paste text, upload photos, or type a description and click the relevant button yourself.

The barcode fallback is the one exception: once AI is enabled, it fires automatically on *every*
scanned barcode the metadata service fails to recognize, with no separate per-scan opt-in. This is
a small extra request per failed scan, worth knowing about even though nothing it produces reaches
you without going through your module's own provider first (see above).

The text/photo import card lives in the admin panel, under **Imports from external services**,
alongside the CSV, Discogs and Libib importers. Plugin drafting lives in the **plugin editor**
(`/create-plugin`), above the manual builder form, and only appears there while creating a new
plugin, not while editing an existing one.

## Getting started

To use the AI assist, you need an API key from an AI provider. Many are free to get started, and
you only need the key for the types you want to import.

### Preset providers

DVinyl comes with presets for five major providers. Pick one, get a key, and you are ready to go:

| Provider | What you need | How to get a key |
| :------- | :------------ | :--------------- |
| OpenRouter | One key, hundreds of models | [openrouter.ai/keys](https://openrouter.ai/keys) |
| OpenAI | One key, one family of models | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| Anthropic | One key, one family of models | [console.anthropic.com/settings/keys](https://console.anthropic.com/settings/keys) |
| Google Gemini | One key, one family of models | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| Custom (Ollama, LM Studio) | None needed | See [Local endpoints](#local-endpoints) below |

### Local endpoints

If you run **Ollama** or **LM Studio** on the same machine or your network, you can point DVinyl at
it for free, no API key is needed. Just choose "Custom (OpenAI-compatible)" and enter the base
URL of your endpoint (for example `http://localhost:11434/v1` for Ollama, or `http://localhost:1234/v1`
for LM Studio; the `/v1` suffix is required). The model field should match what you have running.

## Configuration

### From the admin panel

Open the **Instance** link in the navigation, then scroll to the AI Assist section. You will see
a form with these fields:

- **Provider:** Choose from the presets, or "Custom" for a local or self-hosted endpoint.
- **Base URL:** Only shown if you choose "Custom"; enter your endpoint's base URL.
- **Model:** The model ID to use (the default for each provider is already filled in, but you can
  change it to any other model the provider offers). If the saved model or vision model is one
  DVinyl knows its provider has retired, such as Anthropic's `claude-sonnet-4-5`, DVinyl replaces
  it with the provider's successor (`claude-sonnet-5-5`) the next time it starts, and when a
  backup is restored. OpenAI's `gpt-4o-mini` moves to `gpt-6-luna` the same way, ahead of its
  shutdown on 14 January 2027. A model set through `AI_MODEL` is left as it is.
- **Vision model:** A text input for the model ID used for photo import (reading images). Leave it
  blank to reuse the main model above, or enter a separate model ID if your provider has a
  dedicated vision-capable model.
- **Retries when busy:** How many more times (0 to 5, 2 by default) a request is sent when the
  provider answers that it is busy or overloaded, as free models often do. Each retry waits a
  little longer than the one before, and all of them fit within the request's usual time limit.
  This field stays editable when the other values come from `AI_*` variables.
- **API key:** Paste the key you got from your provider (ignored if using a local endpoint).

There is also a **Test connection** button so you can verify your setup works before saving.

Once you are happy, click **Save**, and the AI assist is ready to use on every collection of the
instance. The key is the instance's: any collection admin can run an AI import or draft a plugin
with it, and anyone who can add items can use the photo search and triggers the barcode fallback,
so requests are billed to whoever owns that key.

### From environment variables

You can also configure the AI assist through environment variables, which is useful for Docker or
automated deployments. They override anything you set in the admin panel:

```
AI_PROVIDER=openrouter
AI_API_KEY=YourAIProviderKeyHere
AI_BASE_URL=https://openrouter.ai/api/v1
AI_MODEL=openai/gpt-4o-mini
```

If you supply an API key through the environment, the feature turns on automatically, even if the
admin panel says it is disabled. This matches how every other external service in DVinyl works
(Discogs, TMDB, etc.), so Docker-secrets deployments never have to touch the UI.

**Precedence:** Environment variables always win. If `AI_API_KEY` is set, DVinyl uses it and ignores
the key you typed in the admin panel. Same for `AI_PROVIDER`, `AI_BASE_URL` and `AI_MODEL`. This
lets your infrastructure team pin a provider in code, while ops teams can swap keys without changing
deploys.

## Security

Your API key is stored encrypted in the database, not as plain text. Encryption uses the
`SESSION_SECRET` from your `.env` file as the key. This means:

- **Key rotation:** If you rotate `SESSION_SECRET`, you will need to re-enter the AI API key: the
  old encrypted value can no longer be decrypted. The same goes for a whole-instance backup restored
  on an instance with a different `SESSION_SECRET`.
- **The key stays with its endpoint:** **Test connection** only sends the saved key (or
  `AI_API_KEY`) to the endpoint it was saved for. To test another provider or another base URL,
  type that provider's key in the form. Saving another provider or base URL without typing a key
  removes the saved one, so it never reaches the new endpoint.
- **The environment is in charge:** while any `AI_*` variable is set, the admin panel can only
  switch the assist on or off; the provider, base URL, model and key come from the environment.
- **Environment variables bypass encryption:** Keys set through `AI_API_KEY` are never stored; they
  are read fresh on every request from the environment.

## A note on accuracy

**AI models invent details.** Even the best models sometimes make up plausible-sounding titles,
creators, years or genres that do not match the item you showed them. That is why every AI-assisted
import path ends in a **review screen** before saving: you see what the AI filled in, you can edit
anything that looks wrong, and only then does it get saved. The AI assist is a shortcut to fill the
form faster, not a reliable automatic metadata source. Treat the results as a first draft, always.

---

[← Back to the README](../README.md)
