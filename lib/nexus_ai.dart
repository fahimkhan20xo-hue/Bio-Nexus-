import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

import 'data.dart';
import 'nexus.dart' show nexusAnswer;
import 'nexus_context.dart';

// ===========================================================================
// Nexus AI: the optional online helper.
//
//  * The app knows only the ADDRESS of the Nexus API. There is no key and no secret in the app.
//  * AI is used only if the server says it is switched on, the user has not turned it off, and the user
//    has accepted the current notice. Otherwise nothing is ever sent.
//  * Everything stays on the phone (install id, token, the choice, the chat). The server keeps nothing about the user.
//  * Whenever the AI cannot answer, the offline Nexus answers instead.
// ===========================================================================

/// The Nexus API. Change this one line to point the app at another server.
/// This is the PRODUCTION Worker. Staging (for tests) is https://nexus-api-staging.fahimkhan2-0-xo.workers.dev
const String kNexusApi = 'https://nexus-api.fahimkhan2-0-xo.workers.dev';

bool get _isTest => Platform.environment.containsKey('FLUTTER_TEST');

String _uuid4() {
  final r = math.Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  String h(int i) => b[i].toRadixString(16).padLeft(2, '0');
  return '${h(0)}${h(1)}${h(2)}${h(3)}-${h(4)}${h(5)}-${h(6)}${h(7)}-${h(8)}${h(9)}-${h(10)}${h(11)}${h(12)}${h(13)}${h(14)}${h(15)}';
}

/// At most [max] characters, never cutting a character in half.
String _clip(String s, int max) {
  final t = s.trim();
  final runes = t.runes;
  if (runes.length <= max) return t;
  return String.fromCharCodes(runes.take(max));
}

// ---------------------------------------------------------------------------
// models
// ---------------------------------------------------------------------------

class AiTurn {
  final bool user;
  final String text;
  const AiTurn(this.user, this.text);
}

class AiAnswer {
  final String text;
  final bool cached;
  final bool truncated;
  final String disclaimerEn;
  final String disclaimerBn;
  const AiAnswer(this.text, this.cached, this.truncated, this.disclaimerEn, this.disclaimerBn);
}

class AiFailure implements Exception {
  final String code;
  final String message;
  final bool fallback; // true: answer with the offline Nexus
  final int? retryAfterSec;
  const AiFailure(this.code, this.message, {this.fallback = false, this.retryAfterSec});

  @override
  String toString() => 'AiFailure($code)';
}

class AiConsent {
  final String version;
  final Map<String, Map<String, String>> text; // language -> title, body, accept, decline
  const AiConsent(this.version, this.text);

  Map<String, String> textFor(String lang) => text[lang] ?? text['en'] ?? const {};
}

// ---------------------------------------------------------------------------
// the client and the small amount of state it keeps on the phone
// ---------------------------------------------------------------------------

class NexusAi extends ChangeNotifier {
  String installId = '';
  String _token = '';
  int _tokenExp = 0; // seconds since 1970, server time
  String consentAccepted = ''; // the notice version the user accepted ('' = not yet)
  bool userOn = true; // the switch in Settings
  bool? serverAi; // null = not known yet (offline, or not asked yet)
  bool declinedThisSession = false; // the user said "Not now": answer offline for the rest of this session
  int? remaining;
  int? dailyLimit;
  int _skew = 0; // server clock minus phone clock, in seconds
  int _checkedMs = 0;
  bool _loaded = false;
  final http.Client _http = http.Client();

  /// The AI entry is shown only when all of this is true.
  bool get available => serverAi == true && userOn;

  Future<File> _file() async {
    final d = await getApplicationSupportDirectory();
    return File('${d.path}/bionexus_nexus_ai.json');
  }

  Future<void> load() async {
    if (_loaded) return;
    _loaded = true;
    if (!_isTest) {
      try {
        final f = await _file();
        if (await f.exists()) {
          final m = jsonDecode(await f.readAsString());
          if (m is Map) {
            installId = (m['installId'] as String?) ?? '';
            _token = (m['token'] as String?) ?? '';
            _tokenExp = (m['tokenExp'] as num?)?.toInt() ?? 0;
            consentAccepted = (m['consent'] as String?) ?? '';
            userOn = m['userOn'] != false;
            _skew = (m['skew'] as num?)?.toInt() ?? 0;
          }
        }
      } catch (e) {
        debugPrint('Could not load Nexus AI: $e');
      }
    }
    if (installId.isEmpty) {
      installId = _uuid4();
      await _save();
    }
    if (!_isTest) unawaited(refreshAvailability());
  }

  Future<void> _save() async {
    if (_isTest) return;
    try {
      final f = await _file();
      await f.writeAsString(
        jsonEncode({
          'installId': installId,
          'token': _token,
          'tokenExp': _tokenExp,
          'consent': consentAccepted,
          'userOn': userOn,
          'skew': _skew,
        }),
        flush: true,
      );
    } catch (e) {
      debugPrint('Could not save Nexus AI: $e');
    }
  }

  Future<void> setUserOn(bool v) async {
    userOn = v;
    notifyListeners();
    await _save();
  }

  Future<void> acceptConsent(String version) async {
    consentAccepted = version;
    userOn = true;
    declinedThisSession = false;
    notifyListeners();
    await _save();
  }

  /// "Not now": no more questions about AI in this session.
  void declineForNow() {
    declinedThisSession = true;
    notifyListeners();
  }

  void markExhausted() {
    remaining = 0;
    notifyListeners();
  }

  int get _nowSec => DateTime.now().millisecondsSinceEpoch ~/ 1000 + _skew;

  /// Asks the server whether AI is switched on. Quiet: a failure just leaves things as they were.
  Future<void> refreshAvailability({bool force = false}) async {
    if (_isTest) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (!force && serverAi != null && now - _checkedMs < 600000) return;
    try {
      final r = await _http.get(Uri.parse('$kNexusApi/v1/health')).timeout(const Duration(seconds: 6));
      if (r.statusCode != 200) return;
      final j = jsonDecode(utf8.decode(r.bodyBytes));
      if (j is! Map) return;
      serverAi = j['aiEnabled'] == true;
      final st = (j['serverTime'] as num?)?.toInt();
      if (st != null) _skew = st - now ~/ 1000;
      _checkedMs = now;
      notifyListeners();
    } catch (e) {
      debugPrint('Nexus AI: no answer from the server: $e');
    }
  }

  AiFailure _failureFrom(http.Response r) {
    try {
      final j = jsonDecode(utf8.decode(r.bodyBytes));
      if (j is Map && j['error'] is Map) {
        final e = j['error'] as Map;
        return AiFailure(
          (e['code'] ?? 'error').toString(),
          (e['message'] ?? '').toString(),
          fallback: e['fallback'] == true,
          retryAfterSec: (e['retryAfterSec'] as num?)?.toInt() ?? int.tryParse(r.headers['retry-after'] ?? ''),
        );
      }
    } catch (_) {
      // not JSON: fall through
    }
    return AiFailure('http_${r.statusCode}', 'The AI service returned an error.', fallback: r.statusCode >= 500);
  }

  Future<http.Response> _call(Future<http.Response> Function() send, {int seconds = 10}) async {
    try {
      return await send().timeout(Duration(seconds: seconds));
    } on TimeoutException {
      throw const AiFailure('network', 'The network was too slow.', fallback: true);
    } catch (e) {
      throw AiFailure('network', 'No connection.', fallback: true);
    }
  }

  Future<void> _ensureToken() async {
    if (_token.isNotEmpty && _tokenExp - _nowSec > 86400) return;
    final r = await _call(() => _http.post(
          Uri.parse('$kNexusApi/v1/register'),
          headers: {'content-type': 'application/json'},
          body: jsonEncode({'installId': installId, 'app': {'version': 'app', 'build': 0}}),
        ));
    if (r.statusCode != 200) throw _failureFrom(r);
    final j = jsonDecode(utf8.decode(r.bodyBytes));
    if (j is! Map || j['token'] is! String) throw const AiFailure('bad_response', 'Unexpected answer.', fallback: true);
    _token = j['token'] as String;
    _tokenExp = (j['expiresAt'] as num?)?.toInt() ?? 0;
    final st = (j['serverTime'] as num?)?.toInt();
    if (st != null) _skew = st - DateTime.now().millisecondsSinceEpoch ~/ 1000;
    await _save();
  }

  Future<void> refreshQuota() async {
    if (_isTest || serverAi != true) return;
    try {
      await _ensureToken();
      final r = await _call(() => _http.get(Uri.parse('$kNexusApi/v1/quota'), headers: {'authorization': 'Bearer $_token'}), seconds: 8);
      if (r.statusCode == 401) {
        _token = '';
        return;
      }
      if (r.statusCode != 200) return;
      final j = jsonDecode(utf8.decode(r.bodyBytes));
      if (j is Map) {
        remaining = (j['remaining'] as num?)?.toInt();
        dailyLimit = (j['dailyLimit'] as num?)?.toInt();
        notifyListeners();
      }
    } catch (e) {
      debugPrint('Nexus AI quota: $e');
    }
  }

  /// The exact notice text and its version, as the server holds them.
  Future<AiConsent> fetchConsent() async {
    final r = await _call(() => _http.get(Uri.parse('$kNexusApi/v1/consent')), seconds: 8);
    if (r.statusCode != 200) throw _failureFrom(r);
    final j = jsonDecode(utf8.decode(r.bodyBytes));
    if (j is! Map || j['version'] is! String || j['text'] is! Map) throw const AiFailure('bad_response', 'Unexpected answer.');
    final out = <String, Map<String, String>>{};
    (j['text'] as Map).forEach((lang, v) {
      if (v is Map) out[lang.toString()] = {for (final e in v.entries) e.key.toString(): e.value.toString()};
    });
    return AiConsent(j['version'] as String, out);
  }

  Map<String, String> _speciesBody(Species s) {
    final m = <String, String>{};
    void put(String k, String v, int max) {
      final t = v.trim();
      if (t.isNotEmpty) m[k] = _clip(t, max);
    }

    put('scientific', s.scientific, 80);
    put('common', s.common, 80);
    put('bangla', s.bangla, 80);
    put('kingdom', s.kingdom, 60);
    put('phylum', s.phylum, 60);
    put('klass', s.klass, 60);
    put('order', s.order, 60);
    put('family', s.family, 60);
    put('genus', s.genus, 60);
    put('description', s.description, 400);
    return m;
  }

  /// One question. Throws [AiFailure]; the caller answers offline when [AiFailure.fallback] is true.
  Future<AiAnswer> ask(
    String question, {
    required String lang,
    Species? species,
    List<AiTurn> history = const [],
    bool retried = false,
  }) async {
    await _ensureToken();
    final turns = history.where((h) => h.text.trim().isNotEmpty).toList();
    final recent = turns.length > 4 ? turns.sublist(turns.length - 4) : turns;
    final body = <String, Object?>{
      'question': _clip(question, 600),
      'lang': lang,
      'consentVersion': consentAccepted,
      if (species != null) 'species': _speciesBody(species),
      if (recent.isNotEmpty) 'history': [for (final h in recent) {'role': h.user ? 'user' : 'assistant', 'text': _clip(h.text, 400)}],
    };
    final r = await _call(
      () => _http.post(
        Uri.parse('$kNexusApi/v1/ask'),
        headers: {
          'content-type': 'application/json',
          'authorization': 'Bearer $_token',
          'x-request-id': _uuid4(),
          'x-timestamp': '$_nowSec',
        },
        body: jsonEncode(body),
      ),
      seconds: 25,
    );
    if (r.statusCode == 401 && !retried) {
      _token = ''; // the token was refused: register again, once
      return ask(question, lang: lang, species: species, history: history, retried: true);
    }
    if (r.statusCode != 200) {
      final f = _failureFrom(r);
      if (f.code == 'consent_required') {
        consentAccepted = ''; // the notice changed: ask again
        notifyListeners();
        await _save();
      }
      throw f;
    }
    final j = jsonDecode(utf8.decode(r.bodyBytes));
    if (j is! Map || j['answer'] is! String) throw const AiFailure('bad_response', 'Unexpected answer.', fallback: true);
    remaining = (j['remaining'] as num?)?.toInt() ?? remaining;
    dailyLimit = (j['dailyLimit'] as num?)?.toInt() ?? dailyLimit;
    notifyListeners();
    final d = j['disclaimer'];
    return AiAnswer(
      (j['answer'] as String).trim(),
      j['cached'] == true,
      j['truncated'] == true,
      d is Map ? (d['en'] ?? '').toString() : '',
      d is Map ? (d['bn'] ?? '').toString() : '',
    );
  }
}

final NexusAi nexusAi = NexusAi();

/// The one-time notice, as a bottom sheet. True when the user accepted the current version.
/// "Not now" is remembered for this session, so the question does not come back on every message.
Future<bool> showNexusAiConsent(BuildContext context, {required Lang lang}) async {
  AiConsent? c;
  try {
    c = await nexusAi.fetchConsent();
  } catch (e) {
    c = null;
  }
  if (c == null || !context.mounted) return false;
  final txt = c.textFor(tr(lang, 'en', 'bn', 'ja') == 'bn' ? 'bn' : 'en');
  final res = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    backgroundColor: _sheetBg,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(28))),
    builder: (ctx) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(22, 22, 22, 16),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(txt['title'] ?? '', style: const TextStyle(color: _fg, fontSize: 20, fontWeight: FontWeight.w600)),
          const SizedBox(height: 12),
          Flexible(
            child: SingleChildScrollView(
              child: Text(txt['body'] ?? '', style: const TextStyle(color: Color(0xFFC3CEC9), fontSize: 14.5, height: 1.5)),
            ),
          ),
          const SizedBox(height: 18),
          Row(children: [
            Expanded(
              child: TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(txt['decline'] ?? 'Not now', style: const TextStyle(color: _muted, fontSize: 15)),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: FilledButton(
                style: FilledButton.styleFrom(backgroundColor: _accent, foregroundColor: Colors.white, padding: const EdgeInsets.symmetric(vertical: 14)),
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(txt['accept'] ?? 'Use AI', style: const TextStyle(fontSize: 15)),
              ),
            ),
          ]),
        ]),
      ),
    ),
  );
  if (res == true) {
    await nexusAi.acceptConsent(c.version);
    return true;
  }
  nexusAi.declineForNow();
  return false;
}

/// Opens the AI page above everything else.
void openNexusAi(Lang lang) {
  nexusNavKey.currentState?.push(
    MaterialPageRoute<void>(builder: (_) => NexusAiPage(lang: lang, species: nexusCtx.species)),
  );
}

// ---------------------------------------------------------------------------
// the screen
// ---------------------------------------------------------------------------

const Color _bg = Color(0xFF050709);
const Color _fg = Color(0xFFECF2EF);
const Color _muted = Color(0xFF8A9791);
const Color _pill = Color(0xFF181D20);
const Color _pillOff = Color(0xFF283035);
const Color _bubbleBg = Color(0xFF1C2226);
const Color _sheetBg = Color(0xFF12171A);
const Color _accent = Color(0xFF34B27F);
const Color _accentSoft = Color(0xFFA7E6C4);

class _AiMsg {
  final bool user;
  final String text;
  final bool offline; // the offline Nexus answered
  final String note; // one quiet line above the text
  final String disclaimer;
  const _AiMsg(this.user, this.text, {this.offline = false, this.note = '', this.disclaimer = ''});
}

class NexusAiPage extends StatefulWidget {
  final Lang lang;
  final Species? species;
  const NexusAiPage({super.key, required this.lang, this.species});

  @override
  State<NexusAiPage> createState() => _NexusAiPageState();
}

class _NexusAiPageState extends State<NexusAiPage> {
  final TextEditingController _ctl = TextEditingController();
  final ScrollController _scroll = ScrollController();
  final List<_AiMsg> _msgs = [];
  bool _busy = false;
  late bool _withSpecies = widget.species != null;

  String t(String en, String bn, String ja) => tr(widget.lang, en, bn, ja);
  String get _code => tr(widget.lang, 'en', 'bn', 'ja');
  bool get _bn => _code == 'bn';

  String get _speciesName {
    final s = widget.species;
    if (s == null) return '';
    if (_bn && s.bangla.isNotEmpty) return s.bangla;
    return s.common.isNotEmpty ? s.common : s.scientific;
  }

  @override
  void initState() {
    super.initState();
    nexusAi.addListener(_onAi);
    nexusAi.refreshQuota();
  }

  @override
  void dispose() {
    nexusAi.removeListener(_onAi);
    _ctl.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _onAi() {
    if (mounted) setState(() {});
  }

  void _toBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scroll.hasClients) return;
      _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 220), curve: Curves.easeOut);
    });
  }

  void _snack(String text) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  void _newChat() => setState(() => _msgs.clear());

  // ---- consent ----

  Future<bool> _consentSheet() async {
    AiConsent? c;
    try {
      c = await nexusAi.fetchConsent();
    } catch (e) {
      c = null;
    }
    if (!mounted) return false;
    if (c == null) {
      _snack(t('Could not load the AI notice. Check your internet and try again.', 'AI নোটিস লোড হয়নি। ইন্টারনেট দেখে আবার চেষ্টা করো।', 'AIの説明を読み込めませんでした。接続を確認してもう一度お試しください。'));
      return false;
    }
    final txt = c.textFor(_bn ? 'bn' : 'en');
    final res = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: _sheetBg,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(28))),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(22, 22, 22, 16),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(txt['title'] ?? '', style: const TextStyle(color: _fg, fontSize: 20, fontWeight: FontWeight.w600)),
            const SizedBox(height: 12),
            Flexible(
              child: SingleChildScrollView(
                child: Text(txt['body'] ?? '', style: const TextStyle(color: Color(0xFFC3CEC9), fontSize: 14.5, height: 1.5)),
              ),
            ),
            const SizedBox(height: 18),
            Row(children: [
              Expanded(
                child: TextButton(
                  onPressed: () => Navigator.pop(ctx, false),
                  child: Text(txt['decline'] ?? 'Not now', style: const TextStyle(color: _muted, fontSize: 15)),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: _accent, foregroundColor: Colors.white, padding: const EdgeInsets.symmetric(vertical: 14)),
                  onPressed: () => Navigator.pop(ctx, true),
                  child: Text(txt['accept'] ?? 'Use AI', style: const TextStyle(fontSize: 15)),
                ),
              ),
            ]),
          ]),
        ),
      ),
    );
    if (res == true) {
      await nexusAi.acceptConsent(c.version);
      return true;
    }
    return false;
  }

  // ---- sending ----

  void _offlineAnswer(String q, String note) {
    String text;
    try {
      text = nexusAnswer(q, screen: nexusCtx.screen, species: _withSpecies ? widget.species : null).text;
    } catch (_) {
      text = t('Sorry, I could not answer that right now.', 'দুঃখিত, এখন উত্তর দিতে পারছি না।', 'すみません、今は答えられません。');
    }
    setState(() => _msgs.add(_AiMsg(false, text, offline: true, note: note)));
  }

  void _noteOnly(String note) => setState(() => _msgs.add(_AiMsg(false, '', note: note)));

  Future<void> _onFailure(AiFailure f, String q) async {
    switch (f.code) {
      case 'consent_required':
        setState(() {
          if (_msgs.isNotEmpty && _msgs.last.user) _msgs.removeLast();
          _busy = false;
        });
        final ok = await _consentSheet();
        if (ok && mounted) await _send(q);
        return;
      case 'daily_limit_reached':
        nexusAi.markExhausted();
        final h = math.max(1, ((f.retryAfterSec ?? 3600) / 3600).ceil());
        _offlineAnswer(
          q,
          t("You have used today's AI answers. They return in about ${h} h. This is the offline Nexus answer.",
              'আজকের AI উত্তর শেষ। প্রায় ${h} ঘণ্টা পর ফিরবে। এটি অফলাইন Nexus-এর উত্তর।',
              '今日のAI回答は使い切りました。約${h}時間後に戻ります。これはオフラインNexusの回答です。'),
        );
        return;
      case 'too_many_concurrent':
      case 'rate_limited':
        _noteOnly(t('Please wait a few seconds and try again.', 'কয়েক সেকেন্ড অপেক্ষা করে আবার চেষ্টা করো।', '数秒待ってからもう一度お試しください。'));
        return;
      default:
        _offlineAnswer(
          q,
          t('AI is not available right now. This is the offline Nexus answer.', 'এখন AI পাওয়া যাচ্ছে না। এটি অফলাইন Nexus-এর উত্তর।', '今はAIを使えません。これはオフラインNexusの回答です。'),
        );
    }
  }

  Future<void> _send([String? preset]) async {
    final q = (preset ?? _ctl.text).trim();
    if (q.isEmpty || _busy) return;
    if (nexusAi.consentAccepted.isEmpty) {
      final ok = await _consentSheet();
      if (!ok || !mounted) return;
    }
    _ctl.clear();
    // only real chat turns go back to the server as history, never notes or offline answers
    final history = [for (final m in _msgs) if (!m.offline && m.text.isNotEmpty) AiTurn(m.user, m.text)];
    setState(() {
      _msgs.add(_AiMsg(true, q));
      _busy = true;
    });
    _toBottom();
    try {
      final a = await nexusAi.ask(q, lang: _code, species: _withSpecies ? widget.species : null, history: history);
      if (!mounted) return;
      setState(() => _msgs.add(_AiMsg(false, a.text, disclaimer: _bn ? a.disclaimerBn : a.disclaimerEn)));
    } on AiFailure catch (f) {
      if (!mounted) return;
      await _onFailure(f, q);
    } catch (e) {
      debugPrint('Nexus AI: $e');
      if (!mounted) return;
      _offlineAnswer(q, t('AI is not available right now. This is the offline Nexus answer.', 'এখন AI পাওয়া যাচ্ছে না। এটি অফলাইন Nexus-এর উত্তর।', '今はAIを使えません。これはオフラインNexusの回答です。'));
    }
    if (mounted) setState(() => _busy = false);
    _toBottom();
  }

  // ---- screen ----

  @override
  Widget build(BuildContext context) {
    final empty = _msgs.isEmpty;
    final left = nexusAi.remaining;
    return NexusScreenTag(
      name: 'NexusAiPage',
      child: Scaffold(
        backgroundColor: _bg,
        resizeToAvoidBottomInset: true,
        body: Stack(children: [
          // a very faint emerald glow rising from the bottom edge
          Positioned(
            left: -80,
            right: -80,
            bottom: -170,
            height: 420,
            child: IgnorePointer(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(radius: 0.75, colors: [_accent.withAlpha(46), _accent.withAlpha(0)]),
                ),
              ),
            ),
          ),
          SafeArea(
            child: Column(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 4, 12, 0),
                child: Row(children: [
                  IconButton(onPressed: () => Navigator.of(context).maybePop(), icon: const Icon(Icons.arrow_back, color: _fg)),
                  const Text('Nexus AI', style: TextStyle(color: _fg, fontSize: 18, fontWeight: FontWeight.w600)),
                  const Spacer(),
                  if (left != null)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: BoxDecoration(color: const Color(0x14FFFFFF), borderRadius: BorderRadius.circular(20)),
                      child: Text(
                        t('${left} left today', 'আজ আর ${left}টি', '今日あと${left}回'),
                        style: const TextStyle(color: _muted, fontSize: 12.5),
                      ),
                    ),
                  IconButton(
                    tooltip: t('New chat', 'নতুন চ্যাট', '新しいチャット'),
                    onPressed: empty ? null : _newChat,
                    icon: Icon(Icons.add_comment_outlined, color: empty ? _pillOff : _fg),
                  ),
                ]),
              ),
              Expanded(child: empty ? _emptyState() : _list()),
              if (empty) _suggestions(),
              if (_withSpecies && widget.species != null) _speciesChip(),
              _inputPill(),
            ]),
          ),
        ]),
      ),
    );
  }

  Widget _emptyState() {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 30),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const SizedBox(width: 72, height: 72, child: CustomPaint(painter: _SparklePainter())),
          const SizedBox(height: 28),
          Text(
            t('Hi, what shall we explore today?', 'হ্যালো, আজ কী জানতে চাও?', 'こんにちは、今日は何を探検しますか？'),
            textAlign: TextAlign.center,
            style: const TextStyle(color: _fg, fontSize: 30, height: 1.25, fontWeight: FontWeight.w300),
          ),
        ]),
      ),
    );
  }

  Widget _suggestions() {
    final name = _speciesName;
    final items = <(IconData, String)>[
      (Icons.bolt_outlined, t('Why are mitochondria called the powerhouse?', 'মাইটোকন্ড্রিয়াকে শক্তিঘর বলা হয় কেন?', 'ミトコンドリアが発電所と呼ばれるのはなぜ？')),
      (Icons.spa_outlined, t('Explain photosynthesis simply', 'সালোকসংশ্লেষণ সহজ করে বোঝাও', '光合成をやさしく説明して')),
      if (_withSpecies && name.isNotEmpty)
        (Icons.travel_explore, t('Tell me about ${name}', '${name} সম্পর্কে বলো', '${name}について教えて'))
      else
        (Icons.biotech_outlined, t('What is DNA and what does it do?', 'ডিএনএ কী এবং এটি কী করে?', 'DNAとは何で、何をするの？')),
    ];
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 0, 14, 10),
      child: Column(children: [
        for (final it in items)
          InkWell(
            borderRadius: BorderRadius.circular(14),
            onTap: _busy ? null : () => _send(it.$2),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 13),
              child: Row(children: [
                Icon(it.$1, color: _accentSoft, size: 22),
                const SizedBox(width: 16),
                Expanded(child: Text(it.$2, style: const TextStyle(color: _fg, fontSize: 16.5))),
              ]),
            ),
          ),
      ]),
    );
  }

  Widget _speciesChip() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
      child: Align(
        alignment: Alignment.centerLeft,
        child: Container(
          padding: const EdgeInsets.fromLTRB(12, 5, 4, 5),
          decoration: BoxDecoration(color: const Color(0x1A34B27F), borderRadius: BorderRadius.circular(18)),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.pets_outlined, size: 15, color: _accentSoft),
            const SizedBox(width: 6),
            Text(t('About: ${_speciesName}', 'প্রসঙ্গ: ${_speciesName}', '話題: ${_speciesName}'), style: const TextStyle(color: _accentSoft, fontSize: 12.5)),
            InkWell(
              borderRadius: BorderRadius.circular(14),
              onTap: () => setState(() => _withSpecies = false),
              child: const Padding(padding: EdgeInsets.all(6), child: Icon(Icons.close, size: 15, color: _muted)),
            ),
          ]),
        ),
      ),
    );
  }

  Widget _list() {
    return ListView.builder(
      controller: _scroll,
      padding: const EdgeInsets.fromLTRB(18, 6, 18, 12),
      itemCount: _msgs.length + (_busy ? 1 : 0),
      itemBuilder: (context, i) {
        if (i >= _msgs.length) return const Padding(padding: EdgeInsets.only(top: 16, bottom: 6), child: _Thinking());
        return _bubble(_msgs[i]);
      },
    );
  }

  Widget _bubble(_AiMsg m) {
    if (m.user) {
      return Align(
        alignment: Alignment.centerRight,
        child: Container(
          margin: const EdgeInsets.only(left: 56, top: 16, bottom: 4),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
          decoration: BoxDecoration(color: _bubbleBg, borderRadius: BorderRadius.circular(20)),
          child: SelectableText(m.text, style: const TextStyle(color: _fg, fontSize: 16, height: 1.4)),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(top: 16, bottom: 4, right: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (m.note.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(padding: const EdgeInsets.only(top: 2), child: Icon(m.offline ? Icons.cloud_off_outlined : Icons.info_outline, size: 14, color: _muted)),
              const SizedBox(width: 6),
              Expanded(child: Text(m.note, style: const TextStyle(color: _muted, fontSize: 12.5, height: 1.3))),
            ]),
          ),
        if (m.text.isNotEmpty) SelectableText(m.text, style: const TextStyle(color: _fg, fontSize: 16.5, height: 1.55)),
        if (m.disclaimer.isNotEmpty)
          Padding(padding: const EdgeInsets.only(top: 8), child: Text(m.disclaimer, style: const TextStyle(color: _muted, fontSize: 11.5))),
      ]),
    );
  }

  Widget _inputPill() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 10),
      child: Container(
        padding: const EdgeInsets.fromLTRB(20, 5, 7, 5),
        decoration: BoxDecoration(color: _pill, borderRadius: BorderRadius.circular(32)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Expanded(
            child: TextField(
              controller: _ctl,
              minLines: 1,
              maxLines: 5,
              keyboardType: TextInputType.multiline,
              textInputAction: TextInputAction.send,
              inputFormatters: [LengthLimitingTextInputFormatter(600)],
              onSubmitted: (_) => _send(),
              cursorColor: _accent,
              style: const TextStyle(color: _fg, fontSize: 16),
              decoration: InputDecoration(
                border: InputBorder.none,
                hintText: t('Ask Nexus AI', 'Nexus AI-কে জিজ্ঞেস করো', 'Nexus AIに聞く'),
                hintStyle: const TextStyle(color: _muted),
                contentPadding: const EdgeInsets.symmetric(vertical: 12),
              ),
            ),
          ),
          const SizedBox(width: 8),
          ValueListenableBuilder<TextEditingValue>(
            valueListenable: _ctl,
            builder: (context, v, _) {
              final ok = v.text.trim().isNotEmpty && !_busy;
              return Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: GestureDetector(
                  onTap: ok ? _send : null,
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 150),
                    width: 44,
                    height: 44,
                    decoration: BoxDecoration(color: ok ? _accent : _pillOff, shape: BoxShape.circle),
                    child: Icon(Icons.arrow_upward, color: ok ? Colors.white : _muted),
                  ),
                ),
              );
            },
          ),
        ]),
      ),
    );
  }
}

/// A four-point star with a soft emerald gradient.
class _SparklePainter extends CustomPainter {
  const _SparklePainter();

  @override
  void paint(Canvas canvas, Size s) {
    final w = s.width;
    final h = s.height;
    final cx = w / 2;
    final cy = h / 2;
    final path = Path()
      ..moveTo(cx, 0)
      ..quadraticBezierTo(cx, cy, w, cy)
      ..quadraticBezierTo(cx, cy, cx, h)
      ..quadraticBezierTo(cx, cy, 0, cy)
      ..quadraticBezierTo(cx, cy, cx, 0)
      ..close();
    final paint = Paint()
      ..shader = const LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [Color(0xFFA7E6C4), Color(0xFF34B27F), Color(0xFF0E8A5F)],
      ).createShader(Rect.fromLTWH(0, 0, w, h));
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

/// Three quietly pulsing dots while the answer is on its way.
class _Thinking extends StatefulWidget {
  const _Thinking();

  @override
  State<_Thinking> createState() => _ThinkingState();
}

class _ThinkingState extends State<_Thinking> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1100))..repeat();

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _c,
      builder: (context, _) => Row(children: [
        for (var i = 0; i < 3; i++)
          Container(
            margin: const EdgeInsets.only(right: 6),
            width: 8,
            height: 8,
            decoration: BoxDecoration(
              color: _accent.withAlpha((90 + 165 * (0.5 + 0.5 * math.sin((_c.value * 2 - i * 0.3) * math.pi))).round().clamp(60, 255).toInt()),
              shape: BoxShape.circle,
            ),
          ),
      ]),
    );
  }
}
