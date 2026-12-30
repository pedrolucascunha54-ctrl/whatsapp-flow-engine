# whatsapp-flow-engine

A conversation flow engine for WhatsApp and [Chatwoot](https://github.com/chatwoot/chatwoot), with
optional blocks powered by Claude. Node.js 20.6+, no npm dependencies. Code comments are in Portuguese.

*Motor de fluxos de conversa para WhatsApp e Chatwoot, com blocos opcionais de IA usando o Claude.*

## What it does

You describe a conversation as a JSON graph of blocks and connections. The engine receives Chatwoot
events, keeps the state of each conversation and decides what to send next.

- **Messages:** text, media, voice, contacts, typing indicator and pauses
- **Questions and menus:** wait for a reply, save it to a field, buttons, lists and timeouts
- **Logic:** conditions by field, tag, date, time and message window; rotating routes
- **Service:** tags, departments, notes and handoff; the bot stops when a person replies
- **WhatsApp templates**, smart intervals and connections between flows
- **Claude blocks:** match a message to one of the allowed options, reply, or understand a free-text
  answer to a menu, with a monthly spending limit per account

## Try it in the terminal

No WhatsApp, Chatwoot or API key needed:

```bash
git clone https://github.com/pedrolucascunha54-ctrl/whatsapp-flow-engine.git
cd whatsapp-flow-engine
npm run simular -- examples/atendimento.json
```

Run the tests with `npm test`.

## Structure

| File | Role |
|---|---|
| `src/grafo/motor.js` | Runs the blocks and keeps the conversation moving |
| `src/grafo/fluxo.js` | Loads and validates a flow |
| `src/grafo/condicao.js` | Evaluates conditions |
| `src/grafo/canal.js` | Sends messages through Meta's API or Chatwoot |
| `src/grafo/ia.js` | Claude blocks and spending limit |
| `src/armazem.js`, `src/chatwoot.js` | State storage and Chatwoot client |
| `test/` | Tests with fake services, and the terminal simulator |

## Status

Early release (0.1.0), extracted from a private product. This repository contains the engine, not a
ready-made server: you connect it to your own webhook. `test/grafo-falso.js` shows how the pieces fit
together.

The JSON format is compatible with flows from Leona, a Brazilian automation tool. This is an
independent project, not affiliated with Leona, Chatwoot, Meta or Anthropic.

## Contributing

Issues and pull requests are welcome, in Portuguese or English.

## License

[MIT](LICENSE)
