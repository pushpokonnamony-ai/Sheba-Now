function escapeTelegramText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getGoogleMapsUrl(location) {
  if (!location || typeof location !== 'object') return '';

  const suppliedUrl = location.googleMapsUrl || location.mapUrl || location.mapsUrl;
  if (typeof suppliedUrl === 'string' && /^https?:\/\//i.test(suppliedUrl)) {
    return suppliedUrl;
  }

  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    return `https://www.google.com/maps?q=${latitude},${longitude}`;
  }

  if (location.fullAddress) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location.fullAddress)}`;
  }

  return '';
}

function parseNotificationBody(body) {
  const rawBody = typeof Buffer !== 'undefined' && Buffer.isBuffer(body)
    ? body.toString('utf8')
    : body;
  const notification = typeof rawBody === 'string'
    ? JSON.parse(rawBody)
    : rawBody;

  if (!notification || typeof notification !== 'object' || Array.isArray(notification)) {
    throw new Error('The request body must be a JSON object.');
  }

  return notification;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed.' });
  }

  let botToken = '';
  let chatId = '';
  let failureStage = 'request body';
  try {
    const notification = parseNotificationBody(req.body);

    failureStage = 'Telegram configuration';
    botToken = process.env.TELEGRAM_BOT_TOKEN;
    chatId = process.env.TELEGRAM_CHAT_ID;
    if (!botToken || !chatId) {
      const missingVariables = [
        !botToken && 'TELEGRAM_BOT_TOKEN',
        !chatId && 'TELEGRAM_CHAT_ID'
      ].filter(Boolean);
      console.error('Telegram notification environment variables are missing:', missingVariables);
      return res.status(500).json({
        error: 'Telegram notification is not configured.',
        details: `Set the following Vercel environment variable(s): ${missingVariables.join(', ')}.`
      });
    }

    failureStage = 'notification validation';
    const notificationType = notification.type || 'booking';
    if (!['booking', 'account'].includes(notificationType)) {
      return res.status(400).json({ error: 'Unsupported Telegram notification type.' });
    }

    if (notificationType === 'account' &&
        ['name', 'email', 'phone'].some((field) => typeof notification[field] !== 'string' || !notification[field].trim())) {
      return res.status(400).json({ error: 'Name, email, and phone are required for account notifications.' });
    }

    failureStage = 'message formatting';
    const booking = notification;
    const locationUrl = getGoogleMapsUrl(booking.location);
    const locationLabel = booking.location?.fullAddress
      ? `${escapeTelegramText(booking.location.fullAddress)}${locationUrl ? ` - <a href="${escapeTelegramText(locationUrl)}">View on Map</a>` : ''}`
      : locationUrl
        ? `<a href="${escapeTelegramText(locationUrl)}">View on Map</a>`
        : '';
    const text = notificationType === 'account'
      ? [
        '👤 <b>নতুন ইউজার অ্যাকাউন্ট তৈরি হয়েছে</b>',
        '',
        `👤 <b>নাম:</b> ${escapeTelegramText(notification.name)}`,
        `📧 <b>ইমেইল:</b> ${escapeTelegramText(notification.email)}`,
        `📞 <b>মোবাইল:</b> ${escapeTelegramText(notification.phone)}`
      ].join('\n')
      : [
        '📢 <b>নতুন বুকিং এসেছে</b>',
        '',
        `🆔 <b>অর্ডার আইডি:</b> ${escapeTelegramText(booking.orderId)}`,
        `🛠️ <b>সেবা:</b> ${escapeTelegramText(booking.service)}`,
        `👤 <b>নাম:</b> ${escapeTelegramText(booking.name)}`,
        `📞 <b>ফোন:</b> ${escapeTelegramText(booking.phone)}`,
        `📍 <b>ঠিকানা:</b> ${escapeTelegramText(booking.address)}`,
        `📝 <b>বিস্তারিত:</b> ${escapeTelegramText(booking.description)}`,
        `📅 <b>তারিখ:</b> ${escapeTelegramText(booking.date)}`,
        `📧 <b>ইমেইল:</b> ${escapeTelegramText(booking.email || 'দেওয়া হয়নি')}`,
        locationLabel
          ? `🗺️ <b>লোকেশন:</b> ${locationLabel}`
          : ''
      ].filter(Boolean).join('\n');

    let telegramResponse;
    let telegramResult;
    try {
      failureStage = 'sending Telegram message';
      telegramResponse = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text,
            parse_mode: 'HTML'
          })
        }
      );
      const responseBody = await telegramResponse.text();
      try {
        telegramResult = JSON.parse(responseBody);
      } catch {
        telegramResult = { description: responseBody || 'Telegram returned an empty or invalid response.' };
      }
    } catch (error) {
      console.error('Telegram API request could not be completed:', error);
      return res.status(502).json({
        error: 'Could not reach the Telegram API.',
        details: error.message
      });
    }

    if (!telegramResponse.ok || telegramResult.ok !== true) {
      const details = telegramResult.description || 'Unknown Telegram API error.';
      console.error('Telegram API rejected notification:', {
        httpStatus: telegramResponse.status,
        errorCode: telegramResult.error_code || null,
        description: details
      });
      return res.status(502).json({
        error: 'Telegram API rejected the notification.',
        details,
        telegramErrorCode: telegramResult.error_code || null,
        telegramHttpStatus: telegramResponse.status
      });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    const details = error instanceof Error ? error.message : 'Unknown error.';
    const safeDetails = [botToken, chatId]
      .filter(Boolean)
      .reduce((message, secret) => message.split(secret).join('[redacted]'), details);
    console.error('Telegram notification failed:', { stage: failureStage, error });
    return res.status(500).json({
      message: 'Telegram notification failed.',
      stage: failureStage,
      details: safeDetails
    });
  }
}
