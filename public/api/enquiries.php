<?php
declare(strict_types=1);

use PHPMailer\PHPMailer\Exception;
use PHPMailer\PHPMailer\PHPMailer;

require_once __DIR__ . '/vendor/phpmailer/Exception.php';
require_once __DIR__ . '/vendor/phpmailer/PHPMailer.php';
require_once __DIR__ . '/vendor/phpmailer/SMTP.php';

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
$host = strtolower(preg_replace('/:\d+$/', '', $_SERVER['HTTP_HOST'] ?? ''));
if ($origin !== '' && strtolower((string) parse_url($origin, PHP_URL_HOST)) !== $host) {
    respond(403, ['message' => 'Request origin is not allowed.']);
}

$ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
$rateFile = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'modaro-enquiry-' . hash('sha256', $ip);
$lastRequest = is_file($rateFile) ? (int) file_get_contents($rateFile) : 0;
if ($lastRequest > time() - 15) {
    respond(429, ['message' => 'Please wait a few seconds before sending another enquiry.']);
}

$rawPayload = file_get_contents('php://input', false, null, 0, 65537);
if ($rawPayload === false || strlen($rawPayload) > 65536) {
    respond(413, ['message' => 'Enquiry data is too large.']);
}
$payload = json_decode($rawPayload, true);
if (!is_array($payload)) {
    respond(400, ['message' => 'Invalid enquiry data.']);
}

$readField = static function (string $key, int $limit = 200) use ($payload): string {
    $value = $payload[$key] ?? '';
    if (!is_scalar($value)) {
        respond(422, ['message' => 'Invalid enquiry data.']);
    }
    $value = trim((string) $value);
    if (strlen($value) > $limit) {
        respond(422, ['message' => 'One of the enquiry fields is too long.']);
    }
    return $value;
};

$kind = strtolower($readField('kind', 30));
$name = $readField('name', 100);
$email = $readField('email', 254);
$allowedKinds = ['stay', 'celebration', 'general', 'newsletter', 'booking'];
if (!in_array($kind, $allowedKinds, true) || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
    respond(422, ['message' => 'Please provide a valid enquiry type and email address.']);
}
if ($kind !== 'newsletter' && $name === '') {
    respond(422, ['message' => 'Please enter your name.']);
}

$fields = [
    'Query type' => $kind,
    'Name' => $name,
    'Email' => $email,
    'Phone' => $readField('phone', 40),
    'Occasion' => $readField('occasion', 100),
    'Preferred date' => $readField('preferredDate', 40),
    'Check-in' => $readField('checkIn', 40),
    'Check-out' => $readField('checkOut', 40),
    'Guests' => $readField('guests', 20),
    'Property' => $readField('property', 150),
    'Message' => $readField('message', 3000),
];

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

$submitted = (new DateTimeImmutable('now', new DateTimeZone('Asia/Kolkata')))->format('d/m/Y, g:i:s a');
$plain = "NEW MODARO WEBSITE QUERY\n\n" . implode("\n", $plainRows) . "\n\nSubmitted: " . $submitted;
$html = '<div style="background:#f4f0e6;padding:32px;font-family:Arial,sans-serif;color:#202720">'
    . '<div style="max-width:620px;margin:auto;background:#fff;padding:28px;border-top:4px solid #d6b46a">'
    . '<h1 style="margin:0 0 6px;font-family:Georgia,serif;color:#183b32">New website enquiry</h1>'
    . '<p style="margin:0 0 22px;color:#777">MODARO — The Luxury Stay</p>'
    . '<table style="width:100%;border-collapse:collapse;font-size:15px">' . implode('', $htmlRows) . '</table>'
    . '<p style="margin:22px 0 0;font-size:12px;color:#777">Submitted: '
    . htmlspecialchars($submitted, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
    . '</p></div></div>';

$configPath = __DIR__ . '/smtp-config.php';
if (!is_file($configPath)) {
    respond(503, ['message' => 'Email delivery is not configured on the website yet.']);
}
$mailConfig = require $configPath;
if (!is_array($mailConfig)
    || empty($mailConfig['smtp_host'])
    || empty($mailConfig['smtp_user'])
    || empty($mailConfig['smtp_pass'])
    || empty($mailConfig['recipient'])) {
    respond(503, ['message' => 'Email delivery is not configured on the website yet.']);
}

try {
    $mail = new PHPMailer(true);
    $mail->isSMTP();
    $mail->Host = (string) $mailConfig['smtp_host'];
    $mail->SMTPAuth = true;
    $mail->Username = (string) $mailConfig['smtp_user'];
    $mail->Password = str_replace(' ', '', (string) $mailConfig['smtp_pass']);
    $mail->SMTPSecure = PHPMailer::ENCRYPTION_STARTTLS;
    $mail->Port = (int) ($mailConfig['smtp_port'] ?? 587);
    $mail->CharSet = 'UTF-8';
    $mail->setFrom($mail->Username, 'MODARO Website');
    $mail->addAddress((string) $mailConfig['recipient']);
    $mail->addReplyTo($email, $name !== '' ? $name : $email);
    $mail->Subject = 'New ' . $kind . ' enquiry - MODARO';
    $mail->isHTML(true);
    $mail->Body = $html;
    $mail->AltBody = $plain;
    $mail->send();
} catch (Exception $error) {
    error_log('MODARO enquiry SMTP delivery failed: ' . $error->getMessage());
    respond(502, ['message' => 'Email delivery failed. Please try again or contact MODARO directly.']);
}

file_put_contents($rateFile, (string) time(), LOCK_EX);
respond(201, ['ok' => true]);
