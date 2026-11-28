// 0.25: Ctrl+K inline editing. Select text in a Lotus text box, press Ctrl+K, say what to change; the
// model rewrites only the selection, and you keep or discard the result.

export function inlineEditMessages(selection: string, instruction: string, before: string, after: string): { role: 'system' | 'user'; content: string }[] {
  const ctx = (t: string, n: number, tail: boolean) => (t.length > n ? (tail ? `…${t.slice(-n)}` : `${t.slice(0, n)}…`) : t);
  return [
    { role: 'system', content: 'You edit a piece of text inside a larger document. Apply the instruction to the SELECTED text only. Reply with the replacement text and nothing else: no quotes, no code fences, no explanation, no notes. Keep the language, formatting and line breaks of the selection unless the instruction says otherwise.' },
    { role: 'user', content: `Text before the selection (for context only):\n${ctx(before, 600, true) || '(none)'}\n\nText after the selection (for context only):\n${ctx(after, 300, false) || '(none)'}\n\nSELECTED text:\n<<<\n${selection}\n>>>\n\nInstruction: ${instruction.trim()}` },
  ];
}

/** Models sometimes wrap the answer anyway: drop thinking, fences, the <<< >>> markers and "Here is…" lines. */
export function cleanInlineEdit(out: string, selection: string): string {
  let t = out.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  t = t.replace(/^(here(?:'s| is)[^\n]*:|sure[^\n]*:|replacement( text)?:)\s*\n/i, '');
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(t);
  if (fence) t = fence[1];
  t = t.replace(/^<<<\n?/, '').replace(/\n?>>>$/, '');
  if (/^(["“'])[\s\S]*(["”'])$/.test(t) && !/^["“']/.test(selection.trim())) t = t.slice(1, -1);
  // Keep the spaces around the selection as they were.
  const lead = /^\s*/.exec(selection)?.[0] ?? '', trail = /\s*$/.exec(selection)?.[0] ?? '';
  return lead + t.trim() + trail;
}
