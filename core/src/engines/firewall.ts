// 0.42 Share chat with my network: Windows Firewall. Another computer can only reach the shared chat
// engine when Windows lets connections in on its port. Windows asks the first time llama-server listens
// on the network ("Allow on private networks"); Settings can also add one inbound rule for the port, on
// private networks only, which needs the administrator's OK once (Windows shows its own prompt).
// Other systems have no firewall Lotus needs to touch: the answer is { windows: false }.

export const FIREWALL_RULE = 'Lotus chat sharing';

export interface FirewallStatus {
  windows: boolean;
  /** Connections to the port are let in on private networks (Lotus's rule, or llama-server allowed by name). */
  allowed: boolean;
  /** Windows blocks llama-server by name (someone pressed Cancel when Windows asked); a block wins over any allow. */
  blocked: boolean;
  error?: string;
}

const safePort = (port: number) => (Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 0);

async function powershell(script: string, timeoutMs = 20_000): Promise<{ out: string; code: number }> {
  const p = Bun.spawn(['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true });
  const kill = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  clearTimeout(kill);
  return { out: `${out}\n${err}`.trim(), code };
}

/** The PowerShell that reports whether the port is let in, as one line of JSON. */
export const firewallCheckScript = (port: number) => `
$port = '${safePort(port)}'
$own = @(Get-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' } | Where-Object { @(($_ | Get-NetFirewallPortFilter).LocalPort) -contains $port })
$apps = @(Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $_.Program -like '*\\llama-server.exe' } | ForEach-Object { $_ | Get-NetFirewallRule } | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' })
[pscustomobject]@{ own = ($own.Count -gt 0); appAllow = (@($apps | Where-Object { $_.Action -eq 'Allow' }).Count -gt 0); appBlock = (@($apps | Where-Object { $_.Action -eq 'Block' }).Count -gt 0) } | ConvertTo-Json -Compress`;

/** The PowerShell that asks Windows (with its administrator prompt) to add the rule for this port. */
export const firewallAllowScript = (port: number) => {
  const inner = `Remove-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -ErrorAction SilentlyContinue; New-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -Description 'Lets computers on your private network reach the chat Lotus shares (Settings, Models, Share chat with my network).' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${safePort(port)} -Profile Private | Out-Null`;
  // -EncodedCommand (UTF-16LE, base64): nothing in the command is split or unquoted on the way to the elevated PowerShell.
  const encoded = Buffer.from(inner, 'utf16le').toString('base64');
  return `Start-Process -FilePath powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${encoded}'`;
};

export async function firewallStatus(port: number): Promise<FirewallStatus> {
  if (process.platform !== 'win32') return { windows: false, allowed: true, blocked: false };
  if (!safePort(port)) return { windows: true, allowed: false, blocked: false, error: 'That port is not valid.' };
  try {
    const { out } = await powershell(firewallCheckScript(port));
    const line = out.split(/\r?\n/).find((l) => l.trim().startsWith('{'));
    const r = JSON.parse(line ?? '{}') as { own?: boolean; appAllow?: boolean; appBlock?: boolean };
    return { windows: true, allowed: !!(r.own || r.appAllow), blocked: !!r.appBlock };
  } catch {
    return { windows: true, allowed: false, blocked: false, error: 'Lotus couldn\'t read the Windows Firewall settings.' };
  }
}

export async function allowFirewall(port: number): Promise<FirewallStatus> {
  if (process.platform !== 'win32') return { windows: false, allowed: true, blocked: false };
  if (!safePort(port)) return { windows: true, allowed: false, blocked: false, error: 'That port is not valid.' };
  const { out, code } = await powershell(firewallAllowScript(port), 120_000);
  const after = await firewallStatus(port);
  if (after.allowed) return after;
  return { ...after, error: code !== 0 || /cancel/i.test(out) ? 'Windows didn\'t add the rule (the permission prompt was cancelled).' : 'Windows didn\'t add the rule.' };
}
