/**
 * Roster portraits. Joseph wants to SEE the guys — but only in help:
 * each roster command's help screen opens with its portrait, and command
 * execution runs clean with no art. (The TARDIS materialization is the
 * exception; that animation is the command itself.)
 * Colored only on a TTY; piped help gets plain text.
 */

export type BannerKind = 'dalek' | 'angel' | 'whisper' | 'cyberman' | 'sonic' | 'master';

const DALEK_LINES = [
  '          EXTERMINATE!',
  '               /',
  '            .-~~~~~-.',
  "         .-'         '-.",
  "      .-'       o       '-. ==o-(",
  '     /=====================\\',
  '    |=======================|',
  '    || | | | | | |  _|_  |',
  '    ||_|_|_|_|_|_|_| |============(',
  '    |_______________________\\',
  '    | 0 | 0 |0 \\ 0\\ 0\\ 0\\)',
  '    | 0 | 0 \\ 0 \\ 0\\ 0\\)',
  '    | 0 |  0 | 0 \\ 0 \\ 0\\)',
  '    | 0 |  0 \\  0 \\ 0 \\ 0\\)',
  '    | 0 \\   0 |  0 \\ 0 \\ 0\\)',
  '    |  0 |  0 \\   0 \\ 0 \\ 0\\)',
  '    |  0 |   0 |   0 \\ 0 \\ 0\\)',
  '    |  0 |  0  \\    0 \\ 0 \\ 0\\)',
  '    |  0 |    0 |    0 \\ 0 \\ 0\\)',
  '    |===============================\\',
] as const;

const ANGEL_LINES = [
  '        \\  .-=========-.  /',
  '         \\ |  _______  | /',
  '          \\| |       | |/',
  '           | |  _ _  | |',
  '          /| | (\\ /) | |\\',
  '         / | |  \\_/  | | \\',
  '        /  |  \\_____/  |  \\',
  '           |  /     \\  |',
  '          /| |       | |\\',
  '         / | |       | | \\',
  '           | |_______| |',
  '          /_____________\\',
] as const;

// Joseph-supplied Whisper Man art (2026-12-21), blank lines kept as pasted.
const WHISPER_LINES = [
  '    .---.',
  '',
  '    |   |',
  '    |   |',
  '  __|___|__',
  '',
  '   | o o |',
  '   |  ^  |',
  '   \\wwwww/',
  "    '---'",
] as const;

// Joseph-supplied mini Cyberman head (2026-12-21), head only.
const CYBERMAN_LINES = [
  '     ╭───────╮',
  '   ┌─┤ ◉   ◉ ├─┐',
  '   │ │   ▲   │ │',
  '   └─┤ ┌───┐ ├─┘',
  '     ╰─┴───┴─╯',
] as const;

// Sonic screwdriver, hand-drawn simple: emitter, collar, handle, point-and-buzz.
const SONIC_LINES = [
  '        *  .  *',
  '      .  \\ | /  .',
  '         .-*-.',
  '        (  ◉  )',
  "         '-.-'",
  '          | |',
  '         _| |_',
  '        |  ~  |',
  '        |=====|',
  '        |  ~  |',
  '        |=====|',
  '         \\___/',
] as const;

// The Master, hand-drawn simple: goatee, high collar, umbrella, always watching.
const MASTER_LINES = [
  '        .-~~~~~~~-.',
  "      .'  _     _  '.",
  '     |   (o)   (o)   |',
  '     |       ^       |',
  '      \\   \\_____/   /',
  "       '.    \\|/    .'",
  '         \\   | |   /',
  '      ____\\  |_|  /____',
  '     /    \\_____/    \\  __',
  '    |  THE MASTER     |/  |',
  '     \\_______________/   |',
  '                         |',
  '                        _|_',
] as const;

const BANNERS: Record<BannerKind, { lines: readonly string[]; color: string }> = {
  master: { lines: MASTER_LINES, color: '\x1b[35m' }, // scheming magenta
  sonic: { lines: SONIC_LINES, color: '\x1b[36m' }, // sonic blue
  dalek: { lines: DALEK_LINES, color: '\x1b[33m' }, // bronze
  angel: { lines: ANGEL_LINES, color: '\x1b[2;37m' }, // weathered stone
  whisper: { lines: WHISPER_LINES, color: '\x1b[2;35m' }, // funereal violet
  cyberman: { lines: CYBERMAN_LINES, color: '\x1b[1;37m' }, // bright steel
};

/** Render one roster portrait. Pure function for tests. */
export function renderBanner(kind: BannerKind, color = true): string {
  const banner = BANNERS[kind];
  if (!color) return banner.lines.join('\n');
  return banner.lines
    .map((line) => {
      // The Cyberman's eyes flare white-hot against the steel.
      const rendered =
        kind === 'cyberman' ? line.replaceAll('◉', `\x1b[1;97m◉\x1b[0m${banner.color}`) : line;
      return `${banner.color}${rendered}\x1b[0m`;
    })
    .join('\n');
}

/** Help text with the roster portrait on top; color only on a TTY. */
export function helpWithPortrait(kind: BannerKind, help: string, isTTY?: boolean): string {
  const color = isTTY ?? Boolean(process.stdout.isTTY);
  return renderBanner(kind, color) + '\n\n' + help + '\n';
}
