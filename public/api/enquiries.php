<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function respond(int $status, array $body): void
{
    http_response_code($status);
    echo json_encode($body);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    respond(405, ['message' => 'Method not allowed.']);
}

$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$host = strtolower($_SERVER['HTTP_HOST'] ?? '');
if ($origin !== '' && strtolower((string) parse_url($origin, PHP_URL_HOST)) !== preg_replace('/:\d+$/', '', $host)) {
    respond(403, ['message' => 'Request origin is not allowed.']);
}

$ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
$rateKey = hash('sha256', $ip);
$rateFile = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'modaro-enquiry-' . $rateKey;
$lastRequest = is_file($rateFile) ? (int) file_get_contents($rateFile) : 0;
if ($lastRequest > time() - 15) {
    respond(429, ['message' => 'Please wait a few seconds before sending another enquiry.']);
}

$raw = file_get_contents('php://input');
$payload = json_decode($raw ?: '', true);
if (!is_array($payload)) {
    respond(400, ['message' => 'Invalid enquiry data.']);
}

$allowedKinds = ['stay', 'celebration', 'general', 'newsletter', 'booking'];
$kind = trim((string) ($payload['kind'] ?? ''));
$email = trim((string) ($payload['email'] ?? ''));
$name = trim((string) ($payload['name'] ?? ''));

if (!in_array(strtolower($kind), $allowedKinds, true) || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
    respond(422, ['message' => 'Please provide a valid enquiry type and email address.']);
}
if (strtolower($kind) !== 'newsletter' && $name === '') {
    respond(422, ['message' => 'Please enter your name.']);
}

$fields = [
    'Query type' => $kind,
    'Name' => $name,
    'Email' => $email,
    'Phone' => trim((string) ($payload['phone'] ?? '')),
    'Occasion' => trim((string) ($payload['occasion'] ?? '')),
    'Preferred date' => trim((string) ($payload['preferredDate'] ?? '')),
    'Check-in' => trim((string) ($payload['checkIn'] ?? '')),
    'Check-out' => trim((string) ($payload['checkOut'] ?? '')),
    'Guests' => trim((string) ($payload['guests'] ?? '')),
    'Property' => trim((string) ($payload['property'] ?? '')),
    'Message' => trim((string) ($payload['message'] ?? '')),
];

foreach ($fields as $label => $value) {
    if (strlen($value) > ($label === 'Message' ? 3000 : 200)) {
        respond(422, ['message' => 'One of the enquiry fields is too long.']);
    }
}

$plainRows = [];
$htmlRows = [];
foreach ($fields as $label => $value) {
    if ($value === '') {
        continue;
    }
    $plainRows[] = $label . ': ' . $value;
    $htmlRows[] = '<tr><th style="padding:10px 12px;border-bottom:1px solid #eee;text-align:left;color:#183b32">'
        . htmlspecialchars($label, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
        . '</th><td style="padding:10px 12px;border-bottom:1px solid #eee;white-space:pre-wrap">'
        . htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
        . '</td></tr>';
}

$submitted = date('d M Y, h:i A') . ' (server time)';
$plain = "NEW MODARO WEBSITE QUERY\n\n" . implode("\n", $plainRows) . "\n\nSubmitted: " . $submitted;
$html = '<div style="background:#f4f0e6;padding:32px;font-family:Arial,sans-serif;color:#202720">'
    . '<div style="max-width:620px;margin:auto;background:#fff;padding:28px;border-top:4px solid #d6b46a">'
    . '<h1 style="margin:0 0 6px;font-family:Georgia,serif;color:#183b32">New website enquiry</h1>'
    . '<p style="margin:0 0 22px;color:#777">MODARO — The Luxury Stay</p>'
    . '<table style="width:100%;border-collapse:collapse;font-size:15px">' . implode('', $htmlRows) . '</table>'
    . '<p style="margin:22px 0 0;font-size:12px;color:#777">Submitted: '
    . htmlspecialchars($submitted, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
    . '</p></div></div>';

$boundary = 'modaro_' . bin2hex(random_bytes(12));
$message = "--{$boundary}\r\n"
    . "Content-Type: text/plain; charset=UTF-8\r\n"
    . "Content-Transfer-Encoding: 8bit\r\n\r\n{$plain}\r\n"
    . "--{$boundary}\r\n"
    . "Content-Type: text/html; charset=UTF-8\r\n"
    . "Content-Transfer-Encoding: 8bit\r\n\r\n{$html}\r\n"
    . "--{$boundary}--";

$serverName = preg_replace('/:\d+$/', '', $_SERVER['SERVER_NAME'] ?? '');
if (!is_string($serverName) || !filter_var($serverName, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME)) {
    $serverName = 'localhost';
}
$fromAddress = 'no-reply@' . $serverName;
$subject = 'New ' . $kind . ' enquiry - MODARO';
$headers = [
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' . $boundary . '"',
    'From: MODARO Website <' . $fromAddress . '>',
    'Reply-To: ' . $email,
];

if (!function_exists('mail') || !mail('modarotheluxuryvilla@gmail.com', $subject, $message, implode("\r\n", $headers))) {
    respond(503, ['message' => 'Email could not be sent. Please try again or contact MODARO directly.']);
}

file_put_contents($rateFile, (string) time(), LOCK_EX);
respond(201, ['ok' => true]);
