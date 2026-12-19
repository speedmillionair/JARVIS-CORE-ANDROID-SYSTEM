export type AppLanguage = 'ar' | 'en';

export type AssistantRuntimeStatus =
  | 'idle'
  | 'thinking'
  | 'researching'
  | 'executing'
  | 'awaiting_approval'
  | 'error';

export type MemoryCategory =
  | 'preference'
  | 'fact'
  | 'project_context'
  | 'contact'
  | 'instruction';

export type ProjectStatus = 'active' | 'paused' | 'completed' | 'archived';
export type PriorityLevel = 'low' | 'medium' | 'high' | 'critical';
export type TaskStatus =
  | 'pending'
  | 'in_progress'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type AiTaskType = 'chat' | 'vision' | 'coding';

export type AiProviderId = 'swift_action';

export interface AiModelOption {
  id: string;
  label: string;
  tasks: AiTaskType[];
}

export interface SystemAiConfig {
  activeProvider: AiProviderId;
  preferredModel: string | null;
  supportedTasks: AiTaskType[];
  availableModels: AiModelOption[];
  endpointUrl: string;
  authMode: 'supabase_user_jwt';
}

export type RiskLevel =
  | 'financial'
  | 'destructive'
  | 'sensitive_comm'
  | 'publishing';

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface ToolEventSummary {
  toolName: string;
  summary: string;
  status: 'success' | 'failed' | 'awaiting_approval' | 'rejected';
  durationMs?: number;
  error?: string;
}

export interface ChatMessageRecord {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  sources: GroundingSource[];
  tool_events: ToolEventSummary[];
  created_at: string;
}

export interface ConversationRecord {
  id: string;
  title: string;
  language: AppLanguage;
  created_at: string;
  updated_at: string;
}

export interface MemoryRecord {
  id: string;
  category: MemoryCategory;
  memory_key: string;
  content: string;
  importance: number;
  active: boolean;
  source_conversation_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  status: ProjectStatus;
  priority: PriorityLevel;
  created_at: string;
  updated_at: string;
}

export interface TaskRecord {
  id: string;
  project_id: string | null;
  title: string;
  notes: string;
  status: TaskStatus;
  priority: PriorityLevel;
  due_at: string | null;
  origin: 'manual' | 'autonomous';
  created_at: string;
  updated_at: string;
}

export interface ToolApprovalRecord {
  id: string;
  conversation_id: string | null;
  action_type: string;
  risk_level: RiskLevel;
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  result: Record<string, unknown> | null;
  created_at: string;
  resolved_at: string | null;
}

export interface ExecutionLogRecord {
  id: string;
  conversation_id: string | null;
  tool_name: string;
  action_summary: string;
  status: 'success' | 'failed' | 'awaiting_approval' | 'rejected';
  input_payload: Record<string, unknown>;
  output_payload: Record<string, unknown>;
  error_message: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface CallSessionRecord {
  id: string;
  provider: string;
  provider_call_id: string | null;
  direction: 'inbound' | 'outbound';
  from_number: string;
  to_number: string;
  status: string;
  transcript: Array<{ speaker: string; text: string; timestamp: string }>;
  summary: string | null;
  linked_task_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
}

export interface ScheduledJobRecord {
  id: string;
  owner_id?: string;
  name: string;
  cron_expression: string;
  prompt_instruction: string;
  risk_tier: 'low_risk' | 'approval_required';
  enabled: boolean;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: string | null;
  created_at: string;
}

export interface OwnerPreferencesRecord {
  owner_id: string;
  language: AppLanguage;
  assistant_name: string;
  response_style: string;
  timezone: string;
}

export type SupabaseCheckStatus =
  | 'ready'
  | 'not_configured'
  | 'connection_error'
  | 'invalid_key'
  | 'missing_schema'
  | 'unknown_error';

export interface GeminiUsageSummary {
  model: string;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface WorkspaceUsageSummary {
  todayTokens: number;
  todayCostUsd: number;
  monthTokens: number;
  monthCostUsd: number;
  dailyAlertLimit: number;
  jobs24hTotal: number;
  jobs24hSuccess: number;
  jobs24hFailed: number;
  jobs24hAwaitingApproval: number;
  lastHealthCheckAt: string | null;
  lastHealthStatus: string | null;
}

export interface GeminiCooldownState {
  active: boolean;
  untilIso: string | null;
  remainingSec: number;
  dimension: 'RPD' | 'RPM' | 'TPM' | 'SEARCH' | 'UNKNOWN' | null;
  model: string | null;
  isDailyExhausted: boolean;
  retryDelaySec: number | null;
  reason: string | null;
}

export type GoldMarginMode = 'points' | 'percent';

export interface GoldMarginConfig {
  mode: GoldMarginMode;
  value: number;
  lookbackCandles: number;
}

export type GoldTimeframeStatus =
  | 'confirmed_breakout'
  | 'liquidity_sweep'
  | 'inside_range'
  | 'error';

export type GoldTimeframeDirection =
  | 'bullish_breakout'
  | 'bearish_breakdown'
  | 'bullish_sweep'
  | 'bearish_sweep'
  | 'neutral';

export interface GoldRecentCandle {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type GoldMacroTrend = 'bullish' | 'bearish' | 'ranging';

export type GoldEventType =
  | 'approaching_level'
  | 'high_breakout'
  | 'low_breakdown'
  | 'liquidity_sweep'
  | 'false_breakout'
  | 'bos'
  | 'choch'
  | 'level_retest';

export interface GoldSwingPoint {
  type: 'high' | 'low';
  price: number;
  datetime: string;
  saudiTime?: string;
  index: number;
}

export interface GoldDetectedEvent {
  eventId: string;
  eventType: GoldEventType;
  timeframe: 'H1' | 'H4';
  direction: 'bullish' | 'bearish';
  level: number;
  closePrice: number;
  currentPrice: number;
  candleTimestamp: string;
  saudiTime: string;
  confirmed: boolean;
  structureTag?: 'BOS' | 'CHoCH' | null;
  confirmationLabelAr: string;
  confirmationLabelEn: string;
  summaryAr: string;
  summaryEn: string;
  alertAuthorized: boolean;
}

export interface GoldSignalAssessment {
  h4MacroTrend: GoldMacroTrend;
  h1StructureTrend: GoldMacroTrend;
  timeframeConflict: boolean;
  conflictReasonAr: string | null;
  conflictReasonEn: string | null;
  qualityScore: number;
  verdict: 'NO_TRADE' | 'WATCH_SETUP' | 'HIGH_QUALITY_STRUCTURE';
  verdictLabelAr: string;
  verdictLabelEn: string;
  reasonsAr: string[];
  reasonsEn: string[];
  disclaimerAr: string;
  disclaimerEn: string;
}

export interface GoldDataFreshness {
  isFresh: boolean;
  staleReason: string | null;
  checkedAtIso: string;
  checkedAtSaudi: string;
  latestH1ClosedUtc: string | null;
  latestH1ClosedSaudi: string | null;
  latestH4ClosedUtc: string | null;
  latestH4ClosedSaudi: string | null;
  exchangeOffsetHours: number;
  marketExpectedOpen: boolean;
}

export type GoldTradingSessionName = 'Asia' | 'London' | 'New York' | 'London-NY Overlap' | 'Off-Hours';

export interface GoldTradingSessionInfo {
  currentSaudiTime: string;
  activeSessions: Array<'Asia' | 'London' | 'New York'>;
  isLondonNyOverlap: boolean;
  primarySessionLabelAr: string;
  primarySessionLabelEn: string;
  dstInfo: {
    londonTzLabel: 'GMT' | 'BST';
    newYorkTzLabel: 'EST' | 'EDT';
    riyadhOffsetHours: 3;
  };
  sessionWindowsKsa: Array<{
    name: 'Asia' | 'London' | 'New York';
    nameAr: string;
    openKsa: string;
    closeKsa: string;
    active: boolean;
  }>;
}

export interface EconomicCalendarEvent {
  id: string;
  title: string;
  currency: string;
  impact: 'High' | 'Medium' | 'Low';
  eventTimeIso: string;
  eventTimeKsa: string;
  forecast: string | null;
  previous: string | null;
  source: string;
  minutesFromNow: number;
  status: 'upcoming' | 'imminent' | 'recent_release' | 'past';
}

export interface GoldEconomicCalendarSnapshot {
  available: boolean;
  source: string;
  fetchedAtIso: string;
  fetchedAtKsa: string;
  error: string | null;
  highImpactWindowActive: boolean;
  imminentEvent: EconomicCalendarEvent | null;
  upcomingUsdEvents: EconomicCalendarEvent[];
  recentUsdEvents: EconomicCalendarEvent[];
}

export interface GoldFairValueGap {
  id: string;
  timeframe: 'H1' | 'H4';
  direction: 'bullish' | 'bearish';
  zoneLow: number;
  zoneHigh: number;
  candleTimestamp: string;
  saudiTime: string;
  mitigated: boolean;
  priceInsideZone: boolean;
}

export interface GoldOrderBlock {
  id: string;
  timeframe: 'H1' | 'H4';
  direction: 'bullish' | 'bearish';
  zoneLow: number;
  zoneHigh: number;
  candleTimestamp: string;
  saudiTime: string;
  mitigated: boolean;
  priceInsideZone: boolean;
}

export interface GoldSupplyDemandZone {
  id: string;
  timeframe: 'H1' | 'H4';
  type: 'supply' | 'demand';
  zoneLow: number;
  zoneHigh: number;
  candleTimestamp: string;
  saudiTime: string;
  tested: boolean;
  strength: 'strong' | 'moderate';
}

export interface GoldSmcZoneSummary {
  fvgs: GoldFairValueGap[];
  orderBlocks: GoldOrderBlock[];
  supplyDemandZones: GoldSupplyDemandZone[];
  activePriceConfluencesAr: string[];
  activePriceConfluencesEn: string[];
}

export interface GoldBreakoutQualityEvaluation {
  score: number;
  grade: 'A' | 'B' | 'C' | 'NO_BREAKOUT';
  candleCloseScore: number;
  momentumScore: number;
  dataAvailabilityNoteAr: string;
  dataAvailabilityNoteEn: string;
  candleVolumeAvailable: false;
  h1H4Aligned: boolean;
  retestStatus: 'confirmed' | 'pending' | 'none';
  factorsAr: string[];
  factorsEn: string[];
}

export interface GoldBreakoutFollowUpRecord {
  sourceEventId: string;
  timeframe: 'H1' | 'H4';
  eventType: string;
  direction: 'bullish' | 'bearish';
  level: number;
  outcome: 'held_continuation' | 'reversed_inside_range' | 'retested_holding';
  evaluatedAtPrice: number;
  deltaUsd: number;
  evaluatedAtSaudi: string;
}

export interface GoldPerformanceAnalytics {
  measurementPeriodStartIso: string | null;
  measurementPeriodEndIso: string | null;
  measurementPeriodLabelKsa: string;
  totalStructureEvents: number;
  totalAlertsDelivered: number;
  evaluatedBreakoutsCount: number;
  pendingEvaluationCount: number;
  breakoutSuccessCount: number;
  breakoutFailureCount: number;
  breakoutSuccessRatePct: number | null;
  averageDeltaUsd: number | null;
  byTimeframe: {
    H1: { total: number; success: number; failed: number; ratePct: number | null };
    H4: { total: number; success: number; failed: number; ratePct: number | null };
  };
  byEventType: Record<string, number>;
}

export interface GoldComponentHealth {
  twelveData: { status: IntegrationConnectionStatus; detail: string | null };
  supabase: { status: 'ready' | 'error'; detail: string | null };
  telegram: { status: 'ready' | 'not_configured' | 'error'; detail: string | null };
  cron: { status: 'ready' | 'degraded' | 'not_configured'; detail: string | null };
}

export interface GoldTimeframeAnalysis {
  timeframe: 'H1' | 'H4';
  interval: '1h' | '4h';
  status: GoldTimeframeStatus;
  direction: GoldTimeframeDirection;
  trend?: GoldMacroTrend;
  closedCandleTimestamp: string | null;
  closedCandleSaudiTime?: string | null;
  closedCandleOpen: number | null;
  closedCandleHigh: number | null;
  closedCandleLow: number | null;
  closedCandleClose: number | null;
  recentCandles?: GoldRecentCandle[];
  referenceSwingHigh: number | null;
  referenceSwingLow: number | null;
  confirmedSwingHighs?: GoldSwingPoint[];
  confirmedSwingLows?: GoldSwingPoint[];
  structureEvents?: GoldDetectedEvent[];
  fvgs?: GoldFairValueGap[];
  orderBlocks?: GoldOrderBlock[];
  supplyDemandZones?: GoldSupplyDemandZone[];
  brokenLevel: number | null;
  marginMode: GoldMarginMode;
  marginValue: number;
  appliedMarginUsd: number;
  lookbackCandles: number;
  noAutoEntrySignal: true;
  error?: string;
}

export interface GoldBreakoutEvent {
  direction: 'high_breakout' | 'low_breakdown';
  eventType?: 'confirmed_breakout' | 'liquidity_sweep' | GoldEventType;
  timeframe: 'H1' | 'H4' | '20d' | '7d' | 'prev_session' | 'custom';
  level: number;
  currentPrice: number;
  closedPrice?: number;
  marginUsed?: number;
}

export interface GoldMonitorSnapshot {
  checkedAt: string;
  saudiTime?: string;
  symbol: string;
  currentPrice: number;
  spotXauPrice: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  previousClose: number | null;
  changePercent: number | null;
  prevSessionHigh: number | null;
  prevSessionLow: number | null;
  swing7dHigh: number | null;
  swing7dLow: number | null;
  swing20dHigh: number | null;
  swing20dLow: number | null;
  customHigh: number | null;
  customLow: number | null;
  source: string;
  dataMode?: 'twelvedata_strict';
  h1?: GoldTimeframeAnalysis;
  h4?: GoldTimeframeAnalysis;
  marginConfig?: GoldMarginConfig;
  freshness?: GoldDataFreshness;
  signalAssessment?: GoldSignalAssessment;
  tradingSession?: GoldTradingSessionInfo;
  economicCalendar?: GoldEconomicCalendarSnapshot;
  smcZones?: GoldSmcZoneSummary;
  breakoutQuality?: GoldBreakoutQualityEvaluation;
  events?: GoldDetectedEvent[];
  errorMessage?: string | null;
  breakouts: GoldBreakoutEvent[];
}

export interface GoldMonitoringStatusReport {
  monitoringActive: boolean;
  schedulingActive: boolean;
  cronSecretConfigured: boolean;
  daemonRunning: boolean;
  daemonLastTickAt: string | null;
  twelveDataStatus: IntegrationConnectionStatus;
  supabaseStatus: 'ready' | 'error';
  telegramStatus: 'ready' | 'not_configured' | 'error';
  componentsHealth?: GoldComponentHealth;
  lastAlertSentAt: string | null;
  lastAlertSummary: string | null;
  lastDailyReportAt?: string | null;
  lastSuccessfulRunAt: string | null;
  lastRunStatus: string | null;
  watchdogState: 'healthy' | 'degraded';
  watchdogReason: string | null;
  activeGoldJob: ScheduledJobRecord | null;
  latestSnapshot: GoldMonitorSnapshot | null;
  recentAlertsCount24h: number;
  recentFollowUps?: GoldBreakoutFollowUpRecord[];
  performanceAnalytics?: GoldPerformanceAnalytics;
}

export type IntegrationCategory = 'market_data' | 'ai_model';

export type IntegrationConnectionStatus = 'connected' | 'failed' | 'not_configured';

export type IntegrationStorageSource =
  | 'supabase_edge_secret'
  | 'server_env'
  | 'runtime_memory'
  | 'none';

export interface TwelveDataUsageReport {
  plan: string | null;
  dailyUsage: number | null;
  planDailyLimit: number | null;
  minutelyUsage: number | null;
  planMinutelyLimit: number | null;
}

export interface IntegrationProviderInfo {
  id: string;
  name: string;
  serviceLabel: string;
  category: IntegrationCategory;
  envVarName: string;
  supportsKeyEntry: boolean;
  supportsConnectionTest: boolean;
  configured: boolean;
  storageSource: IntegrationStorageSource;
  maskedKey: string | null;
  status: IntegrationConnectionStatus;
  lastTestedAt: string | null;
  lastError: string | null;
  usage: TwelveDataUsageReport | null;
  descriptionAr: string;
  descriptionEn: string;
}

export interface ApiIntegrationsOverview {
  providers: IntegrationProviderInfo[];
  edgeFunctionName: string;
  edgeFunctionReady: boolean;
  edgeFunctionUrl: string | null;
  edgeFunctionError: string | null;
  swiftActionUrl: string;
  swiftActionReady: boolean;
  swiftActionError: string | null;
  goldMarginConfig: GoldMarginConfig;
  geminiCooldown: GeminiCooldownState;
}

export interface BackupCounts {
  preferences: number;
  conversations: number;
  messages: number;
  memories: number;
  projects: number;
  tasks: number;
  scheduledJobs: number;
}

export interface JarvisBackupPayload {
  version: 'jarvis_backup_v1';
  exportedAt: string;
  ownerEmail: string;
  includesSecrets: false;
  checksumSha256: string;
  counts: BackupCounts;
  data: {
    preferences: OwnerPreferencesRecord | null;
    conversations: ConversationRecord[];
    messages: ChatMessageRecord[];
    memories: MemoryRecord[];
    projects: ProjectRecord[];
    tasks: TaskRecord[];
    scheduledJobs: ScheduledJobRecord[];
  };
}

export interface BackupVerificationResult {
  valid: boolean;
  checksumValid: boolean;
  version: string | null;
  exportedAt: string | null;
  ownerEmail: string | null;
  counts: BackupCounts | null;
  warnings: string[];
  error: string | null;
}

export interface BackupRestoreResult {
  ok: boolean;
  mode: 'merge' | 'replace';
  restoredCounts: BackupCounts;
  skippedSecretsCount: number;
  warnings: string[];
}

export interface SystemHealthStatus {
  supabaseConfigured: boolean;
  supabaseReachable: boolean;
  supabaseCheckStatus: SupabaseCheckStatus;
  supabaseCheckReason: string | null;
  serviceRoleConfigured: boolean;
  geminiConfigured: boolean;
  swiftActionConfigured: boolean;
  twelveDataConfigured: boolean;
  sipWebhookConfigured: boolean;
  telegramTokenConfigured: boolean;
  telegramChatIdConfigured: boolean;
  telegramWebhookSecretConfigured: boolean;
  cronWebhookConfigured: boolean;
  dailyTokenAlertLimit: number;
  ownerEmailRestricted: boolean;
  schemaReady: boolean;
  missingEnvVars: string[];
}

export type ToolRiskTier = 'low_risk' | 'approval_required' | 'read_only';
export type ToolOperationType = 'read' | 'write' | 'delete' | 'monitor' | 'notify' | 'schema';
export type ToolStatus = 'connected' | 'disconnected' | 'not_configured' | 'error';

export interface ToolRegistryItem {
  name: string;
  displayName: { ar: string; en: string };
  description: { ar: string; en: string };
  category: 'database' | 'management' | 'gold_analytics' | 'notifications' | 'system';
  riskTier: ToolRiskTier;
  operationType: ToolOperationType;
  status: ToolStatus;
  handler: string;
  parameters: Record<string, unknown>;
  lastTestedAt: string | null;
  lastTestResult: {
    ok: boolean;
    durationMs?: number;
    summary?: string;
    error?: string;
  } | null;
}

export interface AutonomousE2ETestResult {
  testNumber: number;
  testId: string;
  title: string;
  titleAr: string;
  status: 'passed' | 'failed' | 'running' | 'skipped';
  toolUsed: string;
  durationMs: number;
  outputSummary: string;
  details?: Record<string, unknown>;
  error?: string;
}

