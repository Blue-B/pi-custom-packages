# pi-openai-persistent

Adds `/persistent` for `openai/gpt-6.3-astra` in Pi. Tested with Pi 1.10.0 and the `openai` provider's Sign in with ChatGPT. API keys and the separate `openai-codex` provider are not supported by this extension.

## Install

From the repository root:

```sh
pi install ./packages/pi-openai-persistent
```

If you installed the root bundle, skip the separate install. Run `/reload` in an open Pi session.

## Use

```text
/model openai/gpt-6.3-astra
/persistent on
```

The footer shows `∞ Persistent` while active. Use `/persistent status` to check, `/persistent off` to stop, or `/persistent` to toggle. New sessions start off. The setting is saved with the current session branch and does not change the default model or normal thinking level.

### Subagents

A child session also starts off. To start one with Persistent Mode on, launch it with pi-subagents on `openai/gpt-6.3-astra` and pass:

```json
{ "options": { "extensionBindings": { "pi-openai-persistent/1": { "on": true } } } }
```

## How it works

This is an unofficial Pi extension for an OpenAI feature. It uses the [request value used by Codex](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/openai_models/reasoning_effort.rs) for Persistent Mode, not the [public Responses API beta](https://developers.openai.com/api/docs/guides/persistent-reasoning). Pi still runs the tools and controls the session. The extension does not add Codex's background execution or waiting features; closing Pi does not keep the local task running. Persistent requests can use more of your ChatGPT quota, and the undocumented request path may change.
