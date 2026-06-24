# WhatsApp Bot

Минимальный backend для Meta WhatsApp webhook с автоответом.

## Что уже реализовано

- `GET /webhook` для Meta verification challenge
- `POST /webhook` для приема событий WhatsApp
- логирование входящего payload
- автоматический текстовый ответ клиенту через WhatsApp Cloud API
- `GET /health` для быстрой проверки, что сервис поднялся

## Быстрый старт

1. Установить зависимости:

```bash
npm install
```

2. Создать `.env`:

```bash
cp .env.example .env
```

3. Заполнить минимум:

```env
APP_ID=881507391664893
BUSINESS_ID=1598662211591948
WEBHOOK_PATH=/webhook
WEBHOOK_VERIFY_TOKEN=ishaker_whatsapp_verify_2026
WHATSAPP_PHONE_NUMBER_ID=...
WHATSAPP_ACCESS_TOKEN=...
```

4. Запустить dev-сервер:

```bash
npm run dev
```

## Значения для Meta webhook

- Callback URL: `https://your-domain.com/webhook`
- Verify token: `ishaker_whatsapp_verify_2026`

Если локально тестируешь через туннель, URL будет вида:

```text
https://your-ngrok-domain.ngrok-free.app/webhook
```

## Логика verification

Сервер ожидает запрос от Meta:

- `hub.mode`
- `hub.verify_token`
- `hub.challenge`

Если токен совпадает, сервер возвращает `hub.challenge`.

## Примечание

Для отправки автоответов нужны `WHATSAPP_PHONE_NUMBER_ID` и `WHATSAPP_ACCESS_TOKEN`. Если они не заданы, webhook продолжит принимать события, но ответы отправляться не будут.
