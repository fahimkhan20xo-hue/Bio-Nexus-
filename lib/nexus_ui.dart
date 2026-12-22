import 'dart:math' as math;

import 'package:flutter/material.dart';

// ===========================================================================
// Small pieces of the Nexus chat that draw an answer.
//
// Answers arrive as plain text. The one structure kept is a table (a line starting with "|"),
// which a phone would otherwise show as rows of bars. A table scrolls sideways when it is wide.
// The whole answer can be selected and copied with a long press.
// ===========================================================================

class _Block {
  final List<String> lines = [];
  final List<List<String>> rows = [];
  bool get isTable => rows.isNotEmpty;
}

final RegExp _sepCell = RegExp(r'^:?-{2,}:?$');

bool _isTableLine(String l) {
  final t = l.trim();
  return t.length > 2 && t.startsWith('|') && t.indexOf('|', 1) > 0;
}

List<String> _cells(String l) {
  var t = l.trim();
  if (t.startsWith('|')) t = t.substring(1);
  if (t.endsWith('|')) t = t.substring(0, t.length - 1);
  return [for (final c in t.split('|')) c.trim()];
}

List<_Block> _split(String text) {
  final out = <_Block>[];
  final lines = text.split('\n');
  var i = 0;
  _Block? plain;
  while (i < lines.length) {
    if (_isTableLine(lines[i]) && i + 1 < lines.length && _isTableLine(lines[i + 1])) {
      final tb = _Block();
      while (i < lines.length && _isTableLine(lines[i])) {
        final cells = _cells(lines[i]);
        final isSep = cells.isNotEmpty && cells.every(_sepCell.hasMatch);
        if (!isSep) tb.rows.add(cells);
        i++;
      }
      if (tb.rows.isNotEmpty) out.add(tb);
      plain = null;
      continue; // (a block of only separator lines is dropped)
    }
    plain ??= _Block();
    if (plain.lines.isEmpty) out.add(plain);
    plain.lines.add(lines[i]);
    i++;
  }
  return out;
}

/// An answer: text, and tables drawn as tables.
class NexusRichText extends StatelessWidget {
  final String text;
  const NexusRichText(this.text, {super.key});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final base = TextStyle(fontSize: 16, height: 1.55, color: cs.onSurface);
    final blocks = _split(text.trim());
    return SelectionArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final b in blocks)
            if (b.isTable)
              _table(context, b.rows)
            else
              Text(b.lines.join('\n').trim(), style: base),
        ],
      ),
    );
  }

  Widget _table(BuildContext context, List<List<String>> rows) {
    final cs = Theme.of(context).colorScheme;
    final cols = rows.fold<int>(0, (m, r) => math.max(m, r.length));
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Table(
          defaultColumnWidth: const IntrinsicColumnWidth(),
          border: TableBorder.all(color: cs.outlineVariant, width: 1),
          children: [
            for (var r = 0; r < rows.length; r++)
              TableRow(
                decoration: r == 0 ? BoxDecoration(color: cs.primary.withValues(alpha: .14)) : null,
                children: [
                  for (var c = 0; c < cols; c++)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 210),
                        child: Text(
                          c < rows[r].length ? rows[r][c] : '',
                          style: TextStyle(fontSize: 14.5, height: 1.35, fontWeight: r == 0 ? FontWeight.w700 : FontWeight.w400, color: cs.onSurface),
                        ),
                      ),
                    ),
                ],
              ),
          ],
        ),
      ),
    );
  }
}
