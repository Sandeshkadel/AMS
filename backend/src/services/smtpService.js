'use strict';

const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const settingsRepository = require('../repositories/settingsRepository');

const SMTP_KEYS = Object.freeze({
  enabled: 'smtp_enabled',
  host: 'smtp_host',
  port: 'smtp_port',
  secure: 'smtp_secure',
  username: 'smtp_username',
  from: 'smtp_from',
  recipients: 'smtp_admin_recipients',
  password: 'smtp_password_encrypted',
  notifyInvalid: 'notify_on_invalid_punch',
});

function encryptionKey() {
  const value = process.env.AMS_SMTP_ENCRYPTION_KEY;
  if (!value || value.length < 24) {
    throw Object.assign(
      new Error('Set AMS_SMTP_ENCRYPTION_KEY to a random secret of at least 24 characters before saving SMTP credentials.'),
      { statusCode: 503, code: 'SMTP_ENCRYPTION_KEY_MISSING' }
    );
  }
  return crypto.scryptSync(value, 'MIH-AMS-SMTP-CREDENTIALS-v1', 32);
}

function encryptPassword(password) {
  if (typeof password !== 'string' || !password) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join(':');
}

function decryptPassword(value) {
  if (!value) return '';
  const parts = String(value).split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw Object.assign(new Error('Saved SMTP credentials cannot be read. Save the password again.'), { code: 'SMTP_CREDENTIALS_INVALID' });
  }
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(parts[1], 'base64')
    );
    decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[3], 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch (error) {
    if (error.code === 'SMTP_ENCRYPTION_KEY_MISSING') throw error;
    throw Object.assign(new Error('Unable to decrypt SMTP credentials. Check AMS_SMTP_ENCRYPTION_KEY or save the SMTP password again.'), {
      code: 'SMTP_DECRYPT_FAILED',
    });
  }
}

function parseRecipients(value) {
  return [...new Set(String(value || '').split(/[;,]/).map((item) => item.trim()).filter(Boolean))];
}

function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 &&
    /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

function safeHeader(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function smtpSettings() {
  const stored = settingsRepository.getSettings();
  return {
    enabled: stored[SMTP_KEYS.enabled] === 'true',
    host: stored[SMTP_KEYS.host] || '',
    port: Number(stored[SMTP_KEYS.port] || 465),
    secure: stored[SMTP_KEYS.secure] !== 'false',
    username: stored[SMTP_KEYS.username] || '',
    from: stored[SMTP_KEYS.from] || '',
    recipients: parseRecipients(stored[SMTP_KEYS.recipients]),
    passwordConfigured: Boolean(stored[SMTP_KEYS.password]),
    notifyInvalid: stored[SMTP_KEYS.notifyInvalid] !== 'false',
    encryptionReady: Boolean(process.env.AMS_SMTP_ENCRYPTION_KEY && process.env.AMS_SMTP_ENCRYPTION_KEY.length >= 24),
  };
}

function publicSmtpSettings() {
  const current = smtpSettings();
  return {
    enabled: current.enabled,
    host: current.host,
    port: current.port,
    secure: current.secure,
    username: current.username,
    from: current.from,
    recipients: current.recipients.join(', '),
    passwordConfigured: current.passwordConfigured,
    notifyInvalid: current.notifyInvalid,
    encryptionReady: current.encryptionReady,
  };
}

function saveSmtpSettings(input = {}) {
  const host = String(input.host || '').trim();
  const port = Number(input.port || 465);
  const secure = input.secure !== false && input.secure !== 'false';
  const username = String(input.username || '').trim();
  const from = String(input.from || '').trim();
  const recipients = parseRecipients(input.recipients);
  const enabled = input.enabled === true || input.enabled === 'true';
  const notifyInvalid = input.notifyInvalid !== false && input.notifyInvalid !== 'false';
  const password = typeof input.password === 'string' ? input.password : '';

  if (host && (!/^[a-zA-Z0-9.-]+$/.test(host) || host.length > 253)) {
    throw Object.assign(new Error('Enter a valid SMTP hostname, without a protocol or path.'), { statusCode: 400 });
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('SMTP port must be between 1 and 65535.'), { statusCode: 400 });
  }
  if (from && !isEmail(from)) {
    throw Object.assign(new Error('Enter a valid sender email address.'), { statusCode: 400 });
  }
  if (username && username.length > 254) {
    throw Object.assign(new Error('SMTP username is too long.'), { statusCode: 400 });
  }
  if (recipients.some((email) => !isEmail(email))) {
    throw Object.assign(new Error('Every administrator recipient must be a valid email address.'), { statusCode: 400 });
  }
  if (password.length > 2048) {
    throw Object.assign(new Error('SMTP password is too long.'), { statusCode: 400 });
  }

  const existing = settingsRepository.getSettings();
  const hasStoredPassword = Boolean(existing[SMTP_KEYS.password]);
  if (enabled && (!host || !from || recipients.length === 0)) {
    throw Object.assign(new Error('To enable SMTP alerts, provide the SMTP host, sender address and at least one administrator recipient.'), { statusCode: 400 });
  }
  if (enabled && username && !password && !hasStoredPassword) {
    throw Object.assign(new Error('Enter the SMTP password before enabling authenticated SMTP.'), { statusCode: 400 });
  }

  const updates = {
    [SMTP_KEYS.enabled]: enabled ? 'true' : 'false',
    [SMTP_KEYS.host]: host,
    [SMTP_KEYS.port]: String(port),
    [SMTP_KEYS.secure]: secure ? 'true' : 'false',
    [SMTP_KEYS.username]: username,
    [SMTP_KEYS.from]: from,
    [SMTP_KEYS.recipients]: recipients.join(','),
    [SMTP_KEYS.notifyInvalid]: notifyInvalid ? 'true' : 'false',
  };
  if (password) updates[SMTP_KEYS.password] = encryptPassword(password);
  settingsRepository.upsertMany(updates);
  return publicSmtpSettings();
}

function waitForSocket(socket, eventName, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      socket.destroy();
      reject(new Error('SMTP connection timed out.'));
    }, timeoutMs);
    const onEvent = () => { cleanup(); resolve(); };
    const onError = (error) => { cleanup(); reject(error); };
    function cleanup() {
      clearTimeout(timer);
      socket.removeListener(eventName, onEvent);
      socket.removeListener('error', onError);
    }
    socket.once(eventName, onEvent);
    socket.once('error', onError);
  });
}

function attachReplyReader(socket) {
  let buffer = '';
  let lines = [];
  const replies = [];
  const waiters = [];
  let failure = null;

  const finishReply = (reply) => {
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(reply);
    else replies.push(reply);
  };

  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    let boundary = buffer.indexOf('\r\n');
    while (boundary >= 0) {
      const line = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      lines.push(line);
      if (/^\d{3} /.test(line)) {
        finishReply(lines.join('\n'));
        lines = [];
      }
      boundary = buffer.indexOf('\r\n');
    }
  };
  const onError = (error) => {
    failure = error;
    while (waiters.length) waiters.shift().reject(error);
  };
  const onClose = () => {
    if (!failure) failure = new Error('SMTP server closed the connection.');
    while (waiters.length) waiters.shift().reject(failure);
  };

  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  return {
    read() {
      if (replies.length) return Promise.resolve(replies.shift());
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    write(command) {
      if (failure) throw failure;
      socket.write(command + '\r\n');
      return this.read();
    },
    detach() {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    },
  };
}

function expectCode(reply, allowed, action) {
  const code = Number(String(reply).slice(0, 3));
  if (!allowed.includes(code)) {
    throw new Error('SMTP ' + action + ' failed (' + code + '): ' + String(reply).replace(/\n/g, ' | '));
  }
  return reply;
}

function encodeSubject(value) {
  return '=?UTF-8?B?' + Buffer.from(safeHeader(value), 'utf8').toString('base64') + '?=';
}

function buildMessage({ from, to, subject, text }) {
  const body = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.startsWith('.') ? '.' + line : line)
    .join('\r\n');
  const messageId = '<' + crypto.randomUUID() + '@mih-ams.local>';
  const date = new Date().toUTCString();
  return [
    'From: <' + safeHeader(from) + '>',
    'To: ' + to.map((address) => '<' + safeHeader(address) + '>').join(', '),
    'Subject: ' + encodeSubject(subject),
    'Date: ' + date,
    'Message-ID: ' + messageId,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    body,
  ].join('\r\n');
}

async function sendSmtpMail({ to, subject, text }) {
  const stored = settingsRepository.getSettings();
  const config = smtpSettings();
  if (!config.host || !config.from) {
    throw Object.assign(new Error('SMTP host and sender address are not configured.'), { code: 'SMTP_NOT_CONFIGURED' });
  }
  if (!to || !Array.isArray(to) || to.length === 0 || to.some((email) => !isEmail(email))) {
    throw new Error('A valid SMTP recipient is required.');
  }
  const password = config.username ? decryptPassword(stored[SMTP_KEYS.password]) : '';
  const secure = config.secure;
  let socket = secure
    ? tls.connect({ host: config.host, port: config.port, servername: config.host, rejectUnauthorized: true })
    : net.connect({ host: config.host, port: config.port });
  socket.setTimeout(20000, () => socket.destroy(new Error('SMTP connection timed out.')));
  let reader = attachReplyReader(socket);
  await waitForSocket(socket, secure ? 'secureConnect' : 'connect');

  try {
    expectCode(await reader.read(), [220], 'greeting');
    expectCode(await reader.write('EHLO mih-ams.local'), [250], 'EHLO');

    if (!secure) {
      expectCode(await reader.write('STARTTLS'), [220], 'STARTTLS');
      reader.detach();
      socket = tls.connect({ socket, servername: config.host, rejectUnauthorized: true });
      await waitForSocket(socket, 'secureConnect');
      reader = attachReplyReader(socket);
      expectCode(await reader.write('EHLO mih-ams.local'), [250], 'TLS EHLO');
    }

    if (config.username) {
      expectCode(await reader.write('AUTH LOGIN'), [334], 'AUTH LOGIN');
      expectCode(await reader.write(Buffer.from(config.username).toString('base64')), [334], 'SMTP username');
      expectCode(await reader.write(Buffer.from(password).toString('base64')), [235], 'SMTP password');
    }

    expectCode(await reader.write('MAIL FROM:<' + config.from + '>'), [250], 'MAIL FROM');
    for (const recipient of to) {
      const reply = await reader.write('RCPT TO:<' + recipient + '>');
      expectCode(reply, [250, 251], 'RCPT TO');
    }
    expectCode(await reader.write('DATA'), [354], 'DATA');
    socket.write(buildMessage({ from: config.from, to, subject, text }) + '\r\n.\r\n');
    expectCode(await reader.read(), [250], 'message delivery');
    await reader.write('QUIT').catch(() => null);
  } finally {
    reader.detach();
    socket.end();
  }
}

function sendAttendanceIssueAlert({ employeeName, employeeCode, date, issues, punches }) {
  const config = smtpSettings();
  if (!config.enabled || !config.notifyInvalid || !config.recipients.length) {
    return Promise.resolve({ skipped: true });
  }
  const issueText = (issues || []).map((issue) => '- ' + issue.message).join('\n');
  const punchText = (punches || []).map((punch) => {
    const label = punch.check_type === 'check_in' ? 'IN' : 'OUT';
    return label + '  ' + String(punch.check_time || '').slice(11, 16);
  }).join('\n');
  const text = [
    'MIH Group Attendance Management System',
    '',
    'An attendance punch sequence needs administrator review.',
    '',
    'Employee: ' + (employeeName || 'Unknown employee'),
    'Employee ID: ' + (employeeCode || 'Not available'),
    'Date: ' + date,
    '',
    'Detected issue(s):',
    issueText || '- Invalid punch sequence',
    '',
    'Recorded punches:',
    punchText || '- No punch details available',
    '',
    'Suggested action:',
    'Open Attendance > Records, filter this employee and date, then use Manage day > Fix whole day.',
    'Check the original K40 event/device record or confirm the real time with the employee before changing a punch.',
    'Do not guess a missing IN or OUT from the sequence.',
  ].join('\n');
  return sendSmtpMail({
    to: config.recipients,
    subject: 'Attendance correction required — ' + (employeeCode || employeeName || 'Employee') + ' — ' + date,
    text,
  });
}

module.exports = {
  SMTP_KEYS,
  encryptPassword,
  decryptPassword,
  parseRecipients,
  publicSmtpSettings,
  saveSmtpSettings,
  sendSmtpMail,
  sendAttendanceIssueAlert,
};
