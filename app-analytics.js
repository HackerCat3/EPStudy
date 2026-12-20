/**
 * app-analytics.js
 * Privacy-first, zero-dependency product analytics wrapper for EPStudy (epstudy.app).
 * Uses existing PostHog instance with anonymous super properties only (no PII, no identify()).
 */
(function (global) {
  'use strict';

  var CONFIG = {
    APP_VERSION: 'pro-v6',
    DEBUG_PARAM: 'analytics_debug',
    DEBUG_STORAGE_KEY: 'ep_analytics_debug',
    SEEN_STORAGE_KEY: 'ep_analytics_seen_v1',
    MAX_QUEUE_SIZE: 50,
    MAX_STRING_LENGTH: 64,
    POLL_INTERVAL_MS: 250,
    MAX_POLL_ATTEMPTS: 40 // 10 seconds max wait for async PostHog load
  };

  var ALLOWED_EVENTS = new Set([
    'app_opened',
    'tab_viewed',
    'onboarding_setting_changed',
    'guide_opened',
    'task_created',
    'task_completed',
    'task_deleted',
    'smart_study_interacted',
    'focus_session_started',
    'focus_session_completed',
    'focus_session_abandoned',
    'canvas_sync_attempted',
    'canvas_sync_succeeded',
    'canvas_sync_failed',
    'schedule_feature_used',
    'skin_equipped',
    'achievement_unlocked',
    'app_reset_confirmed'
  ]);

  var ALLOWED_PROP_KEYS = new Set([
    // Super properties
    'school_division',
    'show_other_tab',
    'canvas_connected',
    'active_skin',
    'unlocked_skins_count',
    'achievements_unlocked_count',
    'total_tasks_bucket',
    'is_pwa_installed',
    'app_version',
    'first_seen_version',
    // Event-specific properties
    'is_returning_user',
    'viewport_bucket',
    'tab_name',
    'previous_tab',
    'setting_name',
    'value',
    'source_tab',
    'source',
    'has_due_date',
    'has_duration_estimate',
    'priority_level',
    'was_overdue',
    'age_bucket',
    'was_completed',
    'action',
    'rec_count_bucket',
    'mode',
    'planned_minutes',
    'linked_to_task',
    'actual_minutes',
    'elapsed_minutes',
    'completion_pct_bucket',
    'trigger',
    'items_synced_bucket',
    'duration_ms_bucket',
    'error_category',
    'feature',
    'interaction',
    'skin_id',
    'previous_skin_id',
    'unlocked_count',
    'achievement_id',
    'total_unlocked',
    'reset_scope'
  ]);

  // Defense-in-depth patterns to block accidental PII or API tokens in string values
  var SENSITIVE_VALUE_PATTERNS = [
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, // Email address
    /\b\d{4,}~[A-Za-z0-9]{16,}\b/,            // Canvas API token format (e.g. 1234~xxxx)
    /\bBearer\s+[A-Za-z0-9._-]{12,}/i,        // Bearer auth header
    /\beyJ[A-Za-z0-9_-]{10,}\./               // JWT token
  ];

  var _queue = [];
  var _pollTimer = null;
  var _pollCount = 0;
  var _appOpenedTracked = false;
  var _activeTab = null;
  var _lastContext = {};
  var _activeTimer = null;

  function isDebugEnabled() {
    try {
      var params = new URLSearchParams(global.location.search);
      if (params.get(CONFIG.DEBUG_PARAM) === '1') return true;
      return global.localStorage.getItem(CONFIG.DEBUG_STORAGE_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function debugLog(action, detail) {
    if (!isDebugEnabled()) return;
    try {
      console.info('[EPAnalytics]', action, detail || '');
    } catch (_) {
      // Ignore console errors
    }
  }

  function getPostHog() {
    try {
      if (global.posthog && typeof global.posthog.capture === 'function') {
        return global.posthog;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function isSensitiveString(str) {
    for (var i = 0; i < SENSITIVE_VALUE_PATTERNS.length; i++) {
      if (SENSITIVE_VALUE_PATTERNS[i].test(str)) return true;
    }
    return false;
  }

  function sanitizeProps(rawProps) {
    var clean = {};
    if (!rawProps || typeof rawProps !== 'object') return clean;

    var keys = Object.keys(rawProps);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (!ALLOWED_PROP_KEYS.has(key)) {
        debugLog('DROPPED_DISALLOWED_KEY', key);
        continue;
      }

      var val = rawProps[key];
      if (val === undefined || val === null) continue;

      if (typeof val === 'boolean') {
        clean[key] = val;
      } else if (typeof val === 'number') {
        if (Number.isFinite(val)) clean[key] = val;
      } else if (typeof val === 'string') {
        var trimmed = val.trim();
        if (!trimmed) continue;
        if (isSensitiveString(trimmed)) {
          debugLog('REDACTED_SENSITIVE_VALUE', key);
          continue;
        }
        clean[key] = trimmed.length > CONFIG.MAX_STRING_LENGTH
          ? trimmed.slice(0, CONFIG.MAX_STRING_LENGTH)
          : trimmed;
      }
    }
    return clean;
  }

  function enqueue(entry) {
    if (_queue.length >= CONFIG.MAX_QUEUE_SIZE) {
      _queue.shift();
    }
    _queue.push(entry);
    startFlushPoll();
  }

  function executeEntry(ph, entry) {
    try {
      if (entry.type === 'capture') {
        ph.capture(entry.event, entry.props);
      } else if (entry.type === 'register' && typeof ph.register === 'function') {
        ph.register(entry.props);
      } else if (entry.type === 'register_once' && typeof ph.register_once === 'function') {
        ph.register_once(entry.props);
      }
    } catch (err) {
      debugLog('SEND_ERROR', err && err.message ? err.message : 'unknown');
    }
  }

  function flushQueue() {
    var ph = getPostHog();
    if (!ph) return false;

    while (_queue.length > 0) {
      var next = _queue.shift();
      executeEntry(ph, next);
    }
    if (_pollTimer) {
      clearInterval(_pollTimer);
      _pollTimer = null;
    }
    return true;
  }

  function startFlushPoll() {
    if (_pollTimer) return;
    _pollCount = 0;
    _pollTimer = setInterval(function () {
      _pollCount++;
      if (flushQueue() || _pollCount >= CONFIG.MAX_POLL_ATTEMPTS) {
        clearInterval(_pollTimer);
        _pollTimer = null;
      }
    }, CONFIG.POLL_INTERVAL_MS);
  }

  function dispatch(entry) {
    var ph = getPostHog();
    if (ph) {
      flushQueue();
      executeEntry(ph, entry);
    } else {
      enqueue(entry);
    }
  }

  // ---- Bucketing & Environment Helpers ----

  function bucketCount(n) {
    var num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num <= 5) return '1-5';
    if (num <= 15) return '6-15';
    if (num <= 30) return '16-30';
    return '31+';
  }

  function bucketDurationMs(ms) {
    var num = Number(ms);
    if (!Number.isFinite(num) || num < 0) return 'unknown';
    if (num < 500) return '<500ms';
    if (num < 1500) return '500ms-1.5s';
    if (num < 4000) return '1.5s-4s';
    return '4s+';
  }

  function bucketAgeHours(ageMs) {
    var hrs = Number(ageMs) / 3600000;
    if (!Number.isFinite(hrs) || hrs < 0) return 'unknown';
    if (hrs < 1) return '<1h';
    if (hrs < 24) return '1h-24h';
    if (hrs < 168) return '1d-7d';
    return '7d+';
  }

  function bucketPercent(pct) {
    var num = Number(pct);
    if (!Number.isFinite(num) || num < 0) return '0-24%';
    if (num < 25) return '0-24%';
    if (num < 50) return '25-49%';
    if (num < 75) return '50-74%';
    return '75-99%';
  }

  function getViewportBucket() {
    try {
      var w = global.innerWidth || 0;
      if (w < 640) return 'mobile';
      if (w < 1024) return 'tablet';
      return 'desktop';
    } catch (_) {
      return 'unknown';
    }
  }

  function isPwaInstalled() {
    try {
      return Boolean(
        (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) ||
        global.navigator.standalone === true
      );
    } catch (_) {
      return false;
    }
  }

  function categorizeSyncError(errOrStatus) {
    try {
      if (typeof errOrStatus === 'number') {
        if (errOrStatus === 401 || errOrStatus === 403) return 'auth_401';
        if (errOrStatus === 429) return 'rate_limit_429';
        if (errOrStatus === 408 || errOrStatus === 504) return 'proxy_timeout';
        return 'unknown';
      }
      var status = errOrStatus && (errOrStatus.status || errOrStatus.statusCode);
      if (status === 401 || status === 403) return 'auth_401';
      if (status === 429) return 'rate_limit_429';
      if (status === 408 || status === 504) return 'proxy_timeout';

      var msg = String((errOrStatus && errOrStatus.message) || errOrStatus || '').toLowerCase();
      if (msg.indexOf('401') !== -1 || msg.indexOf('unauthorized') !== -1 || msg.indexOf('token') !== -1) {
        return 'auth_401';
      }
      if (msg.indexOf('timeout') !== -1 || msg.indexOf('abort') !== -1) return 'proxy_timeout';
      if (msg.indexOf('json') !== -1 || msg.indexOf('parse') !== -1) return 'parse_error';
      if (msg.indexOf('network') !== -1 || msg.indexOf('fetch') !== -1 || msg.indexOf('offline') !== -1) {
        return 'network';
      }
      return 'unknown';
    } catch (_) {
      return 'unknown';
    }
  }

  // ---- Core Public API ----

  /**
   * Track an allowlisted product event.
   */
  function track(eventName, rawProps) {
    if (!ALLOWED_EVENTS.has(eventName)) {
      debugLog('BLOCKED_UNKNOWN_EVENT', eventName);
      return;
    }
    var cleanProps = sanitizeProps(rawProps);
    debugLog('TRACK:' + eventName, cleanProps);
    dispatch({ type: 'capture', event: eventName, props: cleanProps });
  }

  /**
   * Register anonymous cohort Super Properties (diffed so unchanged updates no-op).
   * Pass a safe state snapshot object:
   * {
   *   schoolDivision: 'middle_school' | 'upper_school' | 'unset',
   *   showOtherTab: boolean,
   *   canvasConnected: boolean,
   *   activeSkin: string,
   *   unlockedSkinsCount: number,
   *   achievementsUnlockedCount: number,
   *   totalTasksCount: number
   * }
   */
  function syncContext(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;

    var next = sanitizeProps({
      school_division: snapshot.schoolDivision || 'unset',
      show_other_tab: typeof snapshot.showOtherTab === 'boolean' ? snapshot.showOtherTab : undefined,
      canvas_connected: Boolean(snapshot.canvasConnected),
      active_skin: snapshot.activeSkin || 'default',
      unlocked_skins_count: Number.isFinite(snapshot.unlockedSkinsCount) ? snapshot.unlockedSkinsCount : undefined,
      achievements_unlocked_count: Number.isFinite(snapshot.achievementsUnlockedCount) ? snapshot.achievementsUnlockedCount : undefined,
      total_tasks_bucket: snapshot.totalTasksCount !== undefined ? bucketCount(snapshot.totalTasksCount) : undefined,
      is_pwa_installed: isPwaInstalled(),
      app_version: CONFIG.APP_VERSION
    });

    var changed = false;
    var keys = Object.keys(next);
    for (var i = 0; i < keys.length; i++) {
      if (_lastContext[keys[i]] !== next[keys[i]]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;

    _lastContext = Object.assign({}, _lastContext, next);
    debugLog('REGISTER_SUPER_PROPS', next);
    dispatch({ type: 'register_once', props: { first_seen_version: CONFIG.APP_VERSION } });
    dispatch({ type: 'register', props: next });
  }

  /**
   * Fire app_opened exactly once per page load after state hydration.
   */
  function trackAppOpened(initialTabName) {
    if (_appOpenedTracked) return;
    _appOpenedTracked = true;

    var isReturning = false;
    try {
      isReturning = global.localStorage.getItem(CONFIG.SEEN_STORAGE_KEY) === '1';
      global.localStorage.setItem(CONFIG.SEEN_STORAGE_KEY, '1');
    } catch (_) {
      isReturning = false;
    }

    if (initialTabName) {
      _activeTab = String(initialTabName);
    }

    track('app_opened', {
      is_returning_user: isReturning,
      viewport_bucket: getViewportBucket()
    });
  }

  /**
   * Track tab switches with built-in deduplication.
   */
  function trackTabView(tabName) {
    if (!tabName) return;
    var normalized = String(tabName).trim().toLowerCase();
    if (!normalized || normalized === _activeTab) return;

    var prev = _activeTab || 'none';
    _activeTab = normalized;
    track('tab_viewed', {
      tab_name: normalized,
      previous_tab: prev
    });
  }

  // ---- Focus Timer Lifecycle Helpers (Prevents Double-Firing) ----

  function startFocusSession(opts) {
    var mode = (opts && opts.mode) || 'focus';
    var plannedMinutes = Math.max(1, Math.round(Number((opts && opts.plannedMinutes) || 25)));
    var linkedToTask = Boolean(opts && opts.linkedToTask);

    _activeTimer = {
      mode: mode,
      plannedMinutes: plannedMinutes,
      startedAtMs: Date.now()
    };

    track('focus_session_started', {
      mode: mode,
      planned_minutes: plannedMinutes,
      linked_to_task: linkedToTask
    });
  }

  function completeFocusSession() {
    if (!_activeTimer) return;
    var session = _activeTimer;
    _activeTimer = null;

    var actualMinutes = Math.max(1, Math.round((Date.now() - session.startedAtMs) / 60000));
    track('focus_session_completed', {
      mode: session.mode,
      planned_minutes: session.plannedMinutes,
      actual_minutes: actualMinutes
    });
  }

  function abandonFocusSession() {
    if (!_activeTimer) return;
    var session = _activeTimer;
    _activeTimer = null;

    var elapsedMs = Date.now() - session.startedAtMs;
    if (elapsedMs < 10000) return; // Ignore accidental start/stop clicks under 10s

    var elapsedMinutes = Math.round((elapsedMs / 60000) * 10) / 10;
    var plannedMs = session.plannedMinutes * 60000;
    var pct = plannedMs > 0 ? Math.min(99, Math.round((elapsedMs / plannedMs) * 100)) : 0;

    track('focus_session_abandoned', {
      mode: session.mode,
      planned_minutes: session.plannedMinutes,
      elapsed_minutes: elapsedMinutes,
      completion_pct_bucket: bucketPercent(pct)
    });
  }

  // ---- Privacy Opt-Out Controls ----

  function optOut() {
    try {
      var ph = getPostHog();
      if (ph && typeof ph.opt_out_capturing === 'function') ph.opt_out_capturing();
    } catch (_) {}
  }

  function optIn() {
    try {
      var ph = getPostHog();
      if (ph && typeof ph.opt_in_capturing === 'function') ph.opt_in_capturing();
    } catch (_) {}
  }

  function __debug() {
    return {
      posthogReady: Boolean(getPostHog()),
      queueLength: _queue.length,
      activeTab: _activeTab,
      appOpenedTracked: _appOpenedTracked,
      activeTimer: _activeTimer,
      lastContext: _lastContext
    };
  }

  global.EPAnalytics = {
    track: track,
    syncContext: syncContext,
    trackAppOpened: trackAppOpened,
    trackTabView: trackTabView,
    startFocusSession: startFocusSession,
    completeFocusSession: completeFocusSession,
    abandonFocusSession: abandonFocusSession,
    bucketCount: bucketCount,
    bucketDurationMs: bucketDurationMs,
    bucketAgeHours: bucketAgeHours,
    categorizeSyncError: categorizeSyncError,
    optOut: optOut,
    optIn: optIn,
    __debug: __debug
  };
})(window);
