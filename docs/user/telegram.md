# Telegram bot

Get a Telegram message when an agent finishes, fails, or asks you something, and write back from your phone. The bot runs in the server, so it works with the app window closed.

## Set up

1. In Telegram, open **@BotFather**, send `/newbot`, and copy the token it gives you.
2. Paste the token in **Settings → General → Telegram bot**.
3. Write anything to your new bot. It replies with your Telegram ID.
4. Enter that ID under the token. The bot says hello once it is connected.

If the bot stays silent, check the token and the ID. Give each server its own bot: two servers cannot share one.

## Use it

- **Answer a question**: Press an option, or reply to the message with a number or your own words. When an agent asks several questions at once, reply with one line per question.
- **Write to a chat**: Reply to any message the bot sent about it.
- **Ask something new**: Send a message without replying to anything. It starts a chat without a project, and your next messages continue it. `/new` starts a fresh one.

Approvals for commands and file changes still need the app. The bot reads text only, not photos, files, or voice messages.

## Privacy

The bot obeys only the Telegram ID you entered, but that account can direct your agents, so protect it with two-step verification. Chat titles, answers, and questions pass through Telegram's servers. To disconnect, clear the token in Settings.
