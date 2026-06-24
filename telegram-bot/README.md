# Telegram Bot

Минимальный backend для Telegram webhook с автоответом.

## Что уже реализовано

- `POST /webhook/telegram` для приема обновлений Telegram
- поддержка `X-Telegram-Bot-Api-Secret-Token`
- логирование входящего payload
- автоматический текстовый ответ в тот же чат
- `GET /health` для проверки сервиса

## Быстрый старт

1. Установить зависимости:

```bash
npm install
```

2. Создать `.env`:

```bash
cp .env.example .env
```

3. Заполнить:

```env
TELEGRAM_BOT_TOKEN=...
TELEGRAM_WEBHOOK_SECRET=...
TELEGRAM_WEBHOOK_PATH=/webhook/telegram
```

4. Запустить dev-сервер:

```bash
npm run dev
```

## Регистрация webhook

Пример установки webhook:

```bash
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://tg.shaker.xyz/webhook/telegram",
    "secret_token": "your-secret-token"
  }'
```
