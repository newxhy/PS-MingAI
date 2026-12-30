param(
    [string]$Url,
    [string]$OutFile,
    [string]$BodyFile = '',
    [string]$ContentType = 'application/json',
    [string]$Method = 'POST'
)

# CEP(Photoshop) 进程直连外网可能被本机安全软件拦掉（connect EACCES），
# 这个脚本作为后备通道：由系统子进程发请求，Key 只从环境变量 MINGAI_KEY 读，不进命令行。
# 成功或 HTTP 错误都把响应体原样落盘到 -OutFile，状态码写到 -OutFile.code（0 表示网络层失败，原因写到 -OutFile.err）。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)

if ([string]::IsNullOrWhiteSpace($OutFile)) { exit 2 }
foreach ($f in @($OutFile, ($OutFile + '.code'), ($OutFile + '.err'))) {
    if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
}

try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$key = $env:MINGAI_KEY
if ([string]::IsNullOrWhiteSpace($key)) {
    [IO.File]::WriteAllText($OutFile + '.code', '0', $utf8)
    [IO.File]::WriteAllText($OutFile + '.err', 'missing key env MINGAI_KEY', $utf8)
    exit 1
}

try {
    $headers = @{ Authorization = ('Bearer ' + $key) }
    $req = @{
        Uri = $Url
        Method = $Method
        Headers = $headers
        TimeoutSec = 600
        UseBasicParsing = $true
        OutFile = $OutFile
    }
    if ($Method -eq 'GET') {
        $req.TimeoutSec = 60
    } else {
        $bytes = [IO.File]::ReadAllBytes($BodyFile)
        $req.ContentType = $ContentType
        $req.Body = $bytes
    }
    Invoke-WebRequest @req
    [IO.File]::WriteAllText($OutFile + '.code', '200', $utf8)
    exit 0
} catch {
    $code = 0
    $body = ''
    try {
        $resp = $_.Exception.Response
        if ($resp) {
            $code = [int]$resp.StatusCode
            $s = $resp.GetResponseStream()
            if ($s) {
                $sr = New-Object IO.StreamReader($s, [Text.Encoding]::UTF8)
                $body = $sr.ReadToEnd()
                $sr.Close()
            }
        }
    } catch { }
    if ($code -gt 0) {
        [IO.File]::WriteAllText($OutFile, $body, $utf8)
        [IO.File]::WriteAllText($OutFile + '.code', [string]$code, $utf8)
        exit 0
    }
    [IO.File]::WriteAllText($OutFile + '.code', '0', $utf8)
    [IO.File]::WriteAllText($OutFile + '.err', $_.Exception.Message, $utf8)
    exit 1
}
