import type { AiTaskType, AppLanguage, AssistantRuntimeStatus, TaskStatus } from '../server/types.ts';

export interface TranslationCopy {
  brandTitle: string;
  brandSubtitle: string;
  navCommand: string;
  navProjects: string;
  navMemory: string;
  navLogs: string;
  navIntegrations: string;
  navBackups: string;
  navSystem: string;
  navMore: string;
  moreModulesTitle: string;
  connOnline: string;
  connOffline: string;
  connChecking: string;
  switchLangLabel: string;
  signOut: string;
  newThread: string;
  threadsTitle: string;
  emptyThreads: string;
  askPlaceholder: string;
  sendCommand: string;
  deepResearch: string;
  voiceStage3Btn: string;
  voiceStage3Notice: string;
  taskLabels: Record<AiTaskType, string>;
  attachImageBtn: string;
  removeImageBtn: string;
  visionModeHint: string;
  activeModelLabel: string;
  welcomeTitle: string;
  welcomeSubtitle: string;
  quickPrompts: string[];
  sourcesLabel: string;
  toolsExecutedLabel: string;
  copyMessageBtn: string;
  copiedMessageNotice: string;
  statusLabels: Record<AssistantRuntimeStatus, string>;
  // Auth & Setup
  setupRequiredTitle: string;
  setupRequiredDesc: string;
  missingSecretsLabel: string;
  schemaStatusLabel: string;
  schemaReadyText: string;
  schemaPendingText: string;
  copySqlBtn: string;
  copiedSqlBtn: string;
  recheckBtn: string;
  authSignInTitle: string;
  authSignUpTitle: string;
  authSingleOwnerNote: string;
  emailLabel: string;
  passwordLabel: string;
  signInBtn: string;
  signUpBtn: string;
  switchToSignUp: string;
  switchToSignIn: string;
  emailConfirmNotice: string;
  // Projects & Tasks
  projectsTitle: string;
  tasksTitle: string;
  newProjectBtn: string;
  newTaskBtn: string;
  projectNamePlaceholder: string;
  projectDescPlaceholder: string;
  taskTitlePlaceholder: string;
  taskNotesPlaceholder: string;
  searchPlaceholder: string;
  allFilter: string;
  pendingFilter: string;
  inProgressFilter: string;
  completedFilter: string;
  failedFilter: string;
  noProjects: string;
  noTasks: string;
  createBtn: string;
  cancelBtn: string;
  deleteBtn: string;
  priorityLabels: Record<'low' | 'medium' | 'high' | 'critical', string>;
  taskStatusLabels: Record<TaskStatus, string>;
  autonomousTag: string;
  manualTag: string;
  // Memory
  memoryTitle: string;
  memorySubtitle: string;
  memorySearchPlaceholder: string;
  memorySecurityNote: string;
  addMemoryBtn: string;
  memoryKeyPlaceholder: string;
  memoryContentPlaceholder: string;
  importanceLabel: string;
  noMemories: string;
  memoryCategories: Record<'preference' | 'fact' | 'project_context' | 'contact' | 'instruction', string>;
  // Approvals & Logs
  approvalsTitle: string;
  logsTitle: string;
  approveExecuteBtn: string;
  rejectBtn: string;
  noApprovals: string;
  noLogs: string;
  riskLabels: Record<'financial' | 'destructive' | 'sensitive_comm' | 'publishing', string>;
  logStatusLabels: Record<'success' | 'failed' | 'awaiting_approval' | 'rejected', string>;
  // Backups
  backupsTitle: string;
  backupsSubtitle: string;
  exportBackupBtn: string;
  exportingBackupBtn: string;
  verifyRestoreTitle: string;
  selectBackupFileBtn: string;
  verifyIntegrityBtn: string;
  restoreMergeBtn: string;
  restoreReplaceBtn: string;
  checksumValidLabel: string;
  checksumInvalidLabel: string;
  restoreConfirmReplace: string;
  // System & Stages
  systemTitle: string;
  aiEngineTitle: string;
  aiModelSelectLabel: string;
  customModelPlaceholder: string;
  saveAiConfigBtn: string;
  preferencesTitle: string;
  savePreferencesBtn: string;
  savedNotice: string;
  assistantNameLabel: string;
  timezoneLabel: string;
  roadmapTitle: string;
  sipArchitectureTitle: string;
  sipArchitectureDesc: string;
  sipNoLiveNotice: string;
  noCallsYet: string;
  scheduledJobsTitle: string;
  scheduledJobsDesc: string;
  addJobBtn: string;
  jobNamePlaceholder: string;
  jobCronPlaceholder: string;
  jobPromptPlaceholder: string;
  noJobsYet: string;
  riskTierLabel: string;
  riskLowAuto: string;
  riskApprovalRequired: string;
  enableImmediatelyLabel: string;
  enableJobBtn: string;
  pauseJobBtn: string;
  runNowBtn: string;
  nextRunLabel: string;
  lastRunLabel: string;
  cronStatusReady: string;
  cronStatusMissing: string;
  usageTitle: string;
  todayTokensLabel: string;
  monthTokensLabel: string;
  jobs24hLabel: string;
  lastHealthLabel: string;
  triggerHealthBtn: string;
  tokensUnit: string;
  goldMonitorTitle: string;
  goldMonitorDesc: string;
  goldCheckNowBtn: string;
  goldAddJobBtn: string;
  goldNoSnapshotYet: string;
  goldBreakoutActive: string;
  goldNoBreakout: string;
}

export const COPY: Record<AppLanguage, TranslationCopy> = {
  ar: {
    brandTitle: 'J.A.R.V.I.S.',
    brandSubtitle: 'المساعد الشخصي الذكي المتكامل · swift-action',
    navCommand: 'الأوامر',
    navProjects: 'المهام',
    navMemory: 'الذاكرة',
    navLogs: 'السجلات',
    navIntegrations: 'APIs',
    navBackups: 'نسخ',
    navSystem: 'النظام',
    navMore: 'المزيد',
    moreModulesTitle: 'وحدات النظام والأدوات',
    connOnline: 'متصل',
    connOffline: 'غير متصل',
    connChecking: 'جارٍ الفحص',
    switchLangLabel: 'EN',
    signOut: 'تسجيل الخروج',
    newThread: 'جلسة جديدة',
    threadsTitle: 'المحادثات المحفوظة',
    emptyThreads: 'لا توجد جلسات سابقة بعد.',
    askPlaceholder: 'اكتب أمرك بالعربية أو الإنجليزية (أو جرّب /gold, /tasks, /health)...',
    sendCommand: 'إرسال',
    deepResearch: 'تحليل برمجي / معمق',
    voiceStage3Btn: 'الصوت (قريباً)',
    voiceStage3Notice:
      'يعمل محرك الذكاء حالياً عبر swift-action لمهام chat وvision وcoding. واجهة الصوت المباشر غير مفعّلة بعد.',
    taskLabels: {
      chat: 'محادثة (chat)',
      vision: 'رؤية (vision)',
      coding: 'برمجة (coding)',
    },
    attachImageBtn: 'إرفاق صورة',
    removeImageBtn: 'إزالة الصورة',
    visionModeHint: 'أرفق صورة (PNG/JPEG/WebP حتى 4 ميجابايت) ليتم تحليلها مع رسالتك عبر swift-action.',
    activeModelLabel: 'النموذج',
    welcomeTitle: 'مرحباً بك في مركز قيادة J.A.R.V.I.S.',
    welcomeSubtitle:
      'مساعدك الشخصي الذكي عبر محرك swift-action (chat / vision / coding) مع استمرارية المحادثة ومراقبة الذهب والذاكرة الآمنة.',
    quickPrompts: [
      '/gold',
      'لخّص لي أولويات مشاريعي ومهامي المفتوحة الحالية بشكل تنفيذي واضح',
      'ساعدني في كتابة دالة TypeScript نظيفة للتحقق من سلامة البيانات',
      '/health',
    ],
    sourcesLabel: 'المصادر الموثقة',
    toolsExecutedLabel: 'إجراءات الخادم',
    copyMessageBtn: 'نسخ',
    copiedMessageNotice: 'تم النسخ',
    statusLabels: {
      idle: 'جاهز للأوامر',
      thinking: 'يعالج الطلب عبر swift-action...',
      researching: 'يحلّل السياق...',
      executing: 'ينفّذ على الخادم...',
      awaiting_approval: 'بانتظار موافقتك الصريحة',
      error: 'تعذّر إكمال الطلب',
    },
    setupRequiredTitle: 'إعداد الاتصال الخارجي بـ Supabase',
    setupRequiredDesc:
      'يعمل النظام بقاعدة بيانات Supabase PostgreSQL مع عزل كامل (RLS) للمالك الوحيد. أضف متغيرات البيئة في إعدادات Secrets بالخادم ونفّذ ملف الجداول SQL مرة واحدة.',
    missingSecretsLabel: 'المتغيرات الناقصة في الخادم',
    schemaStatusLabel: 'حالة جداول PostgreSQL',
    schemaReadyText: 'الجداول جاهزة',
    schemaPendingText: 'بانتظار تنفيذ schema.sql في Supabase SQL Editor',
    copySqlBtn: 'نسخ كود SQL للجداول',
    copiedSqlBtn: 'تم نسخ كود SQL',
    recheckBtn: 'إعادة فحص الاتصال',
    authSignInTitle: 'تسجيل دخول المالك',
    authSignUpTitle: 'تفعيل حساب المالك الوحيد',
    authSingleOwnerNote:
      'وصول خاص لمالك واحد فقط. يتم التحقق من الجلسة ومفاتيح Supabase حصرياً عبر الخادم.',
    emailLabel: 'البريد الإلكتروني',
    passwordLabel: 'كلمة المرور',
    signInBtn: 'دخول',
    signUpBtn: 'إنشاء حساب المالك',
    switchToSignUp: 'أول مرة؟ أنشئ حساب المالك الوحيد',
    switchToSignIn: 'لديك حساب بالفعل؟ تسجيل الدخول',
    emailConfirmNotice:
      'تم إنشاء الحساب. يرجى تأكيد بريدك الإلكتروني عبر رابط Supabase ثم تسجيل الدخول.',
    projectsTitle: 'المشاريع',
    tasksTitle: 'المهام',
    newProjectBtn: 'مشروع جديد',
    newTaskBtn: 'مهمة جديدة',
    projectNamePlaceholder: 'اسم المشروع',
    projectDescPlaceholder: 'وصف مختصر أو أهداف المشروع',
    taskTitlePlaceholder: 'عنوان المهمة',
    taskNotesPlaceholder: 'ملاحظات التنفيذ (اختياري)',
    searchPlaceholder: 'بحث في المشاريع والمهام...',
    allFilter: 'الكل',
    pendingFilter: 'قيد الانتظار',
    inProgressFilter: 'قيد التنفيذ',
    completedFilter: 'مكتملة',
    failedFilter: 'فشلت',
    noProjects: 'لا توجد مشاريع بعد. أضف مشروعاً يدوياً من هنا.',
    noTasks: 'لا توجد مهام مطابقة للفلتر الحالي.',
    createBtn: 'حفظ',
    cancelBtn: 'إلغاء',
    deleteBtn: 'حذف',
    priorityLabels: {
      low: 'منخفضة',
      medium: 'متوسطة',
      high: 'عالية',
      critical: 'حرجة',
    },
    taskStatusLabels: {
      pending: 'قيد الانتظار',
      in_progress: 'قيد التنفيذ',
      awaiting_approval: 'بانتظار الموافقة',
      completed: 'مكتملة',
      failed: 'فشلت',
      cancelled: 'ملغاة',
    },
    autonomousTag: 'تلقائي',
    manualTag: 'يدوي',
    memoryTitle: 'خزينة الذاكرة الآمنة',
    memorySubtitle:
      'تُدار الذاكرة يدوياً من هنا بموافقتك الكاملة، ويسترجعها المساعد تلقائياً في المحادثات.',
    memorySearchPlaceholder: 'ابحث في الذاكرة المحفوظة...',
    memorySecurityNote:
      'حماية صارمة: يُمنع حفظ كلمات المرور أو مفاتيح API أو رموز JWT داخل الذاكرة.',
    addMemoryBtn: 'إضافة ذاكرة',
    memoryKeyPlaceholder: 'عنوان مختصر (مثل: أسلوب التقارير)',
    memoryContentPlaceholder: 'المعلومة التي توافق على حفظها...',
    importanceLabel: 'الأهمية',
    noMemories: 'لا توجد عناصر ذاكرة مطابقة حالياً.',
    memoryCategories: {
      preference: 'تفضيل شخصي',
      fact: 'حقيقة',
      project_context: 'سياق مشروع',
      contact: 'جهة اتصال',
      instruction: 'توجيه دائم',
    },
    approvalsTitle: 'طلبات الموافقة عالية الخطورة',
    logsTitle: 'سجل العمليات والأخطاء والاتصال',
    approveExecuteBtn: 'موافقة وتنفيذ',
    rejectBtn: 'رفض',
    noApprovals: 'لا توجد طلبات موافقة معلّقة حالياً.',
    noLogs: 'لم تُسجّل عمليات بعد.',
    riskLabels: {
      financial: 'مالي',
      destructive: 'حذف / تعديل حساس',
      sensitive_comm: 'تواصل خارجي حساس',
      publishing: 'نشر مهم',
    },
    logStatusLabels: {
      success: 'نجح',
      failed: 'فشل',
      awaiting_approval: 'بانتظار الموافقة',
      rejected: 'مرفوض',
    },
    backupsTitle: 'النسخ الاحتياطي والاستعادة الآمنة',
    backupsSubtitle:
      'تصدير جميع بيانات مساحة العمل والإعدادات بصيغة JSON موقّعة ببصمة SHA-256 (دون أي مفاتيح API أو أسرار)، مع فحص السلامة قبل الاستعادة.',
    exportBackupBtn: 'تصدير نسخة احتياطية (JSON)',
    exportingBackupBtn: 'جارٍ التصدير...',
    verifyRestoreTitle: 'فحص السلامة والاستعادة من ملف',
    selectBackupFileBtn: 'اختر ملف نسخة احتياطية (.json)',
    verifyIntegrityBtn: 'التحقق من السلامة',
    restoreMergeBtn: 'استعادة بالدمج الآمن (Merge)',
    restoreReplaceBtn: 'استعادة بالاستبدال الكامل (Replace)',
    checksumValidLabel: 'التوقيع SHA-256 سليم ومطابق',
    checksumInvalidLabel: 'فشل التحقق من بصمة SHA-256 — الملف غير سليم أو معدّل',
    restoreConfirmReplace:
      'تحذير: وضع الاستبدال سيحذف المحادثات والمهام والذكريات الحالية ويستبدلها بمحتوى النسخة. اضغط تأكيد الاستبدال للمتابعة.',
    systemTitle: 'إعدادات النظام والخدمات',
    aiEngineTitle: 'محرك الذكاء الاصطناعي واختيار النموذج (swift-action)',
    aiModelSelectLabel: 'النموذج المفضل عبر OpenRouter',
    customModelPlaceholder: 'أو اكتب معرّف نموذج مخصص (مثل: openai/gpt-4o)',
    saveAiConfigBtn: 'حفظ إعدادات المحرك',
    preferencesTitle: 'تفضيلات المساعد والمالك',
    savePreferencesBtn: 'حفظ التفضيلات',
    savedNotice: 'تم الحفظ',
    assistantNameLabel: 'اسم المساعد',
    timezoneLabel: 'المنطقة الزمنية',
    roadmapTitle: 'حالة النظام والاتصالات',
    sipArchitectureTitle: 'معمارية الهاتف والـ SIP (المرحلة 5)',
    sipArchitectureDesc:
      'طبقة Webhooks مستقلة عن المزوّد ومجهزة لاستقبال وإجراء المكالمات وتسجيل النصوص والملخصات (متوافقة مع الأرقام السعودية +966) دون الارتباط بمزود محدد بعد.',
    sipNoLiveNotice:
      'تنبيه: الاتصال الهاتفي الفعلي غير مفعّل في هذه المرحلة ولا تتم محاكاة أي مكالمات.',
    noCallsYet: 'لا توجد سجلات مكالمات واردة عبر SIP بعد.',
    scheduledJobsTitle: 'الأتمتة المجدولة (24/7)',
    scheduledJobsDesc:
      'جدول المهام الدورية في قاعدة البيانات (مراقبة الذهب تعمل برمجياً، ومهام الذكاء عبر swift-action).',
    addJobBtn: 'إضافة جدول مهيّأ',
    jobNamePlaceholder: 'اسم المهمة المجدولة (مثل: ملخص الأخبار الصباحي)',
    jobCronPlaceholder: 'تعبير Cron (مثل: 0 8 * * *)',
    jobPromptPlaceholder: 'التعليمات المطلوب تنفيذها...',
    noJobsYet: 'لا توجد مهام مجدولة محفوظة بعد.',
    riskTierLabel: 'مستوى المخاطرة',
    riskLowAuto: 'منخفض المخاطرة — تنفيذ تلقائي',
    riskApprovalRequired: 'يتطلب موافقة صريحة قبل التنفيذ',
    enableImmediatelyLabel: 'تفعيل الجدولة التلقائية فور الحفظ',
    enableJobBtn: 'تفعيل',
    pauseJobBtn: 'إيقاف مؤقت',
    runNowBtn: 'تشغيل الآن',
    nextRunLabel: 'التشغيل القادم',
    lastRunLabel: 'آخر تشغيل',
    cronStatusReady: 'محفّز 24/7 مفعّل (CRON_WEBHOOK_SECRET جاهز)',
    cronStatusMissing: 'أضف CRON_WEBHOOK_SECRET في أسرار الخادم لتفعيل التشغيل التلقائي الخارجي',
    usageTitle: 'ملخص عمليات J.A.R.V.I.S. وصحة 24/7',
    todayTokensLabel: 'استهلاك اليوم',
    monthTokensLabel: 'استهلاك 30 يوماً',
    jobs24hLabel: 'المهام (24 ساعة)',
    lastHealthLabel: 'آخر فحص صحة',
    triggerHealthBtn: 'فحص وإرسال تقرير الآن',
    tokensUnit: 'توكن',
    goldMonitorTitle: 'مراقب أسعار الذهب وكسر القمم والقيعان (برمجياً)',
    goldMonitorDesc:
      'يعمل برمجياً عبر bright-responder وTwelve Data (0 استهلاك AI) ويرسل تنبيه Telegram فوري وممنوع من التكرار عند كسر القمم أو القيعان.',
    goldCheckNowBtn: 'فحص السعر الآن',
    goldAddJobBtn: 'جدولة فحص الذهب كل 15 د',
    goldNoSnapshotYet: 'اضغط "فحص السعر الآن" لجلب السعر المباشر ومستويات القمم والقيعان البرمجية.',
    goldBreakoutActive: 'تم رصد كسر مستوى',
    goldNoBreakout: 'ضمن النطاق (لا يوجد كسر حالياً)',
  },
  en: {
    brandTitle: 'J.A.R.V.I.S.',
    brandSubtitle: 'Intelligent Personal Operating System · swift-action',
    navCommand: 'Command',
    navProjects: 'Tasks',
    navMemory: 'Memory',
    navLogs: 'Logs',
    navIntegrations: 'APIs',
    navBackups: 'Backups',
    navSystem: 'System',
    navMore: 'More',
    moreModulesTitle: 'System Modules & Tools',
    connOnline: 'Connected',
    connOffline: 'Disconnected',
    connChecking: 'Checking',
    switchLangLabel: 'عربي',
    signOut: 'Sign Out',
    newThread: 'New Thread',
    threadsTitle: 'Saved Threads',
    emptyThreads: 'No saved threads yet.',
    askPlaceholder: 'Issue a command in English or Arabic (or /gold, /tasks, /health)...',
    sendCommand: 'Send',
    deepResearch: 'Deep Mode',
    voiceStage3Btn: 'Voice (Soon)',
    voiceStage3Notice:
      'AI execution routes exclusively through swift-action (chat, vision, coding). Live streaming voice is not active.',
    taskLabels: {
      chat: 'Chat',
      vision: 'Vision',
      coding: 'Coding',
    },
    attachImageBtn: 'Attach Image',
    removeImageBtn: 'Remove Image',
    visionModeHint: 'Attach a PNG/JPEG/WebP image (max 4MB) for swift-action vision analysis.',
    activeModelLabel: 'Model',
    welcomeTitle: 'Welcome to J.A.R.V.I.S. Command Center',
    welcomeSubtitle:
      'Your intelligent personal assistant powered exclusively by swift-action (chat, vision, coding) with persistent context, safe memory, and gold monitoring.',
    quickPrompts: [
      '/gold',
      'Summarize my current active projects and open tasks concisely',
      'Write a clean TypeScript helper to validate JSON backup integrity',
      '/health',
    ],
    sourcesLabel: 'Verified Sources',
    toolsExecutedLabel: 'Server Actions',
    copyMessageBtn: 'Copy',
    copiedMessageNotice: 'Copied',
    statusLabels: {
      idle: 'Standing By',
      thinking: 'Processing via swift-action...',
      researching: 'Analyzing Context...',
      executing: 'Executing Server Action...',
      awaiting_approval: 'Awaiting Explicit Approval',
      error: 'Request Failed',
    },
    setupRequiredTitle: 'External Supabase Connection Setup',
    setupRequiredDesc:
      'This system persists data in your External Supabase PostgreSQL database with strict single-owner Row Level Security (RLS). Add server secrets in Settings > Secrets and run schema.sql once.',
    missingSecretsLabel: 'Missing Server Secrets',
    schemaStatusLabel: 'PostgreSQL Schema Status',
    schemaReadyText: 'Tables Ready',
    schemaPendingText: 'Run schema.sql in Supabase SQL Editor',
    copySqlBtn: 'Copy SQL Schema',
    copiedSqlBtn: 'SQL Copied',
    recheckBtn: 'Re-check Connection',
    authSignInTitle: 'Owner Sign In',
    authSignUpTitle: 'Claim Single-Owner Account',
    authSingleOwnerNote:
      'Private single-owner access only. Authentication and Supabase credentials remain strictly on the server.',
    emailLabel: 'Email Address',
    passwordLabel: 'Password',
    signInBtn: 'Sign In',
    signUpBtn: 'Create Owner Account',
    switchToSignUp: 'First time? Claim single-owner account',
    switchToSignIn: 'Already registered? Sign in',
    emailConfirmNotice:
      'Account created. Confirm your email via Supabase if verification is enabled, then sign in.',
    projectsTitle: 'Projects',
    tasksTitle: 'Tasks',
    newProjectBtn: 'New Project',
    newTaskBtn: 'New Task',
    projectNamePlaceholder: 'Project name',
    projectDescPlaceholder: 'Brief scope or objectives',
    taskTitlePlaceholder: 'Task title',
    taskNotesPlaceholder: 'Execution notes (optional)',
    searchPlaceholder: 'Search projects and tasks...',
    allFilter: 'All',
    pendingFilter: 'Pending',
    inProgressFilter: 'In Progress',
    completedFilter: 'Completed',
    failedFilter: 'Failed',
    noProjects: 'No projects yet. Create one manually here.',
    noTasks: 'No tasks match the current filter.',
    createBtn: 'Save',
    cancelBtn: 'Cancel',
    deleteBtn: 'Delete',
    priorityLabels: {
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      critical: 'Critical',
    },
    taskStatusLabels: {
      pending: 'Pending',
      in_progress: 'In Progress',
      awaiting_approval: 'Awaiting Approval',
      completed: 'Completed',
      failed: 'Failed',
      cancelled: 'Cancelled',
    },
    autonomousTag: 'Automated',
    manualTag: 'Manual',
    memoryTitle: 'Safe Long-Term Memory Vault',
    memorySubtitle:
      'Manage approved facts and preferences manually here; J.A.R.V.I.S. injects safe items into session context.',
    memorySearchPlaceholder: 'Search saved memories...',
    memorySecurityNote:
      'Strict Security: Storing passwords, passcodes, API keys, or JWT tokens in memory is blocked.',
    addMemoryBtn: 'Add Memory',
    memoryKeyPlaceholder: 'Short key (e.g., Report Format)',
    memoryContentPlaceholder: 'Details you explicitly approve saving...',
    importanceLabel: 'Importance',
    noMemories: 'No matching memories found.',
    memoryCategories: {
      preference: 'Preference',
      fact: 'Fact',
      project_context: 'Project Context',
      contact: 'Contact',
      instruction: 'Instruction',
    },
    approvalsTitle: 'High-Risk Approval Queue',
    logsTitle: 'Execution, Connection & Error Logs',
    approveExecuteBtn: 'Approve & Execute',
    rejectBtn: 'Reject',
    noApprovals: 'No pending approval requests.',
    noLogs: 'No execution logs recorded yet.',
    riskLabels: {
      financial: 'Financial',
      destructive: 'Destructive',
      sensitive_comm: 'Sensitive Communication',
      publishing: 'Important Publishing',
    },
    logStatusLabels: {
      success: 'Success',
      failed: 'Failed',
      awaiting_approval: 'Awaiting Approval',
      rejected: 'Rejected',
    },
    backupsTitle: 'Secure Backup & Restore',
    backupsSubtitle:
      'Export workspace data and settings as SHA-256 checksummed JSON (zero API keys or secrets), verify integrity, and restore cleanly.',
    exportBackupBtn: 'Export Verified Backup (JSON)',
    exportingBackupBtn: 'Exporting...',
    verifyRestoreTitle: 'Verify Integrity & Restore from File',
    selectBackupFileBtn: 'Choose Backup File (.json)',
    verifyIntegrityBtn: 'Verify Checksum',
    restoreMergeBtn: 'Safe Merge Restore',
    restoreReplaceBtn: 'Full Replace Restore',
    checksumValidLabel: 'SHA-256 Integrity Check Passed',
    checksumInvalidLabel: 'SHA-256 Checksum Failed — File Corrupted or Modified',
    restoreConfirmReplace:
      'Warning: Replace mode deletes existing conversations, tasks, projects, memories, and jobs before restoring. Click Confirm Replace to proceed.',
    systemTitle: 'System & Service Settings',
    aiEngineTitle: 'AI Engine & Model Selection (swift-action)',
    aiModelSelectLabel: 'Preferred OpenRouter Model',
    customModelPlaceholder: 'Or enter custom model slug (e.g., openai/gpt-4o)',
    saveAiConfigBtn: 'Save AI Settings',
    preferencesTitle: 'Assistant & Owner Preferences',
    savePreferencesBtn: 'Save Preferences',
    savedNotice: 'Saved',
    assistantNameLabel: 'Assistant Name',
    timezoneLabel: 'Timezone',
    roadmapTitle: 'System & Connection Status',
    sipArchitectureTitle: 'Provider-Independent SIP Telephony (Stage 5)',
    sipArchitectureDesc:
      'Modular webhook layer ready for inbound/outbound call events, transcripts, and summaries (compatible with Saudi +966 numbers) without locking to a provider yet.',
    sipNoLiveNotice:
      'Live telephony is not active in this stage and no calls are simulated.',
    noCallsYet: 'No SIP call sessions ingested yet.',
    scheduledJobsTitle: 'Scheduled Automation (24/7)',
    scheduledJobsDesc:
      'PostgreSQL schedule registry (Gold monitor runs programmatically; AI jobs invoke swift-action).',
    addJobBtn: 'Stage Scheduled Job',
    jobNamePlaceholder: 'Job name (e.g., Morning Briefing)',
    jobCronPlaceholder: 'Cron expression (e.g., 0 8 * * *)',
    jobPromptPlaceholder: 'Autonomous instruction to run...',
    noJobsYet: 'No scheduled jobs staged yet.',
    riskTierLabel: 'Risk Tier',
    riskLowAuto: 'Low Risk — Auto Execute',
    riskApprovalRequired: 'Approval Required Before Running',
    enableImmediatelyLabel: 'Enable 24/7 schedule immediately',
    enableJobBtn: 'Enable',
    pauseJobBtn: 'Pause',
    runNowBtn: 'Run Now',
    nextRunLabel: 'Next Run',
    lastRunLabel: 'Last Run',
    cronStatusReady: '24/7 Runner Ready (CRON_WEBHOOK_SECRET configured)',
    cronStatusMissing: 'Add CRON_WEBHOOK_SECRET in Server Secrets to enable external cron triggers',
    usageTitle: 'J.A.R.V.I.S. AI Usage & 24/7 Health Monitor',
    todayTokensLabel: 'Today Usage',
    monthTokensLabel: '30-Day Usage',
    jobs24hLabel: 'Jobs (24h)',
    lastHealthLabel: 'Last Health Check',
    triggerHealthBtn: 'Run & Send Health Check',
    tokensUnit: 'tokens',
    goldMonitorTitle: 'Programmatic Gold & Breakout Monitor',
    goldMonitorDesc:
      'Runs deterministically via bright-responder & Twelve Data (0 AI tokens) and sends deduplicated Telegram alerts on confirmed breakouts.',
    goldCheckNowBtn: 'Check Price Now',
    goldAddJobBtn: 'Schedule 15m Gold Monitor',
    goldNoSnapshotYet: 'Click "Check Price Now" to load live gold price and programmatic swing highs/lows.',
    goldBreakoutActive: 'Breakout Detected',
    goldNoBreakout: 'Within Range (No Breakout)',
  },
};

