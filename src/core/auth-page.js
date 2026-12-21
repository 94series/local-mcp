// Shared standard authentication page template for both OAuth (/oauth/authorize)
// and Remote Web Workbench (/ & /remote/chat/* unauthenticated gate).

export function htmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function extractEmbeddedCredential(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return "";
  if (
    /^https?:\/\//i.test(trimmed) ||
    /(?:^|[?&#])(?:secret-key|secret_key|key|k)=/i.test(trimmed) ||
    trimmed.includes("secret-key=")
  ) {
    try {
      const parsed = new URL(
        /^https?:\/\//i.test(trimmed) ? trimmed : `https://local.invalid/${trimmed.replace(/^\/+/, "")}`
      );
      const fromQuery =
        parsed.searchParams.get("secret-key") ||
        parsed.searchParams.get("secret_key") ||
        parsed.searchParams.get("key");
      if (fromQuery && fromQuery.trim()) return fromQuery.trim();
      const hashBody = parsed.hash.replace(/^#/, "");
      if (hashBody) {
        const hashParams = new URLSearchParams(hashBody);
        const fromHash =
          hashParams.get("k") ||
          hashParams.get("secret-key") ||
          hashParams.get("key");
        if (fromHash && fromHash.trim()) return fromHash.trim();
      }
    } catch {
      const m = trimmed.match(/(?:^|[?&#])(?:secret-key|secret_key|key|k)=([^&#\s]+)/i);
      if (m && m[1]) {
        try {
          return decodeURIComponent(m[1]).trim();
        } catch {
          return m[1].trim();
        }
      }
    }
  }
  return "";
}

export function sanitizeSessionRedirectPath(rawPath) {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed || /[\r\n\0\\]/.test(trimmed) || trimmed.startsWith("//")) return "";
  try {
    const parsed = new URL(trimmed, "https://local.invalid");
    if (parsed.origin !== "https://local.invalid") return "";
    if (!/^\/remote\/chat(?:\/|$)/i.test(parsed.pathname) || parsed.pathname.startsWith("//")) return "";
    parsed.searchParams.delete("secret-key");
    parsed.searchParams.delete("secret_key");
    parsed.searchParams.delete("key");
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return "";
  }
}

export function extractSessionDeepLinkTarget(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return "";
  let candidate = "";
  if (/^https?:\/\//i.test(trimmed)) {
    candidate = trimmed.split(/\s+/)[0];
  } else if (/^\/remote\/chat(?:\/|[?#]|$)/i.test(trimmed)) {
    candidate = trimmed.split(/\s+/)[0];
  } else {
    const embeddedUrl = trimmed.match(/https?:\/\/[^\s"'<>]+\/remote\/chat(?:[/?#][^\s"'<>]*)?/i);
    if (embeddedUrl && embeddedUrl[0]) {
      candidate = embeddedUrl[0].replace(/[),.;!?]+$/, "");
    }
  }
  if (!candidate) return "";
  try {
    const parsed = /^https?:\/\//i.test(candidate)
      ? new URL(candidate)
      : new URL(candidate, "https://local.invalid");
    return sanitizeSessionRedirectPath(`${parsed.pathname}${parsed.search}`);
  } catch {
    return "";
  }
}

export function analyzeAuthInput(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return { kind: "empty", key: "", targetPath: "" };
  const embeddedKey = extractEmbeddedCredential(trimmed);
  const targetPath = extractSessionDeepLinkTarget(trimmed);
  if (embeddedKey) {
    return { kind: "credential_url", key: embeddedKey, targetPath };
  }
  if (targetPath) {
    return { kind: "session_link_without_key", key: "", targetPath };
  }
  return { kind: "credential", key: trimmed, targetPath: "" };
}

export function extractCredentialFromInput(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return "";
  return extractEmbeddedCredential(trimmed) || trimmed;
}

const OAUTH_I18N = {
  zh: {
    pageTitle: "连接授权 · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "授权 {client} 连接本机",
    descKeyTpl: "即将接入「{server}」，两步完成本机授权：",
    descPinTpl: "即将接入「{server}」。请输入本机 LocalMCP 客户端中配置的独立控制授权码。",
    fieldKeyLabel: "连接密钥",
    fieldPinLabel: "控制授权码",
    placeholderKey: "粘贴连接密钥或带 secret-key 的完整链接",
    placeholderPin: "输入独立控制授权码",
    showBtn: "显示",
    hideBtn: "隐藏",
    pasteBtn: "粘贴",
    submitBtn: "确认授权",
    submittingBtn: "授权中...",
    errorKey: "连接密钥不匹配，请打开本机 LocalMCP 客户端核对当前密钥后重试。",
    errorPin: "控制授权码不匹配，请核对本机设置后重试。",
    targetLabel: "目标设备",
    deviceIdLabel: "设备 ID",
    step1Pre: "打开 LocalMCP「01 接入」，点击",
    step1Chip: "复制连接地址",
    step2Text: "回到此页点击下方「粘贴」并确认授权",
    sessionBadge: "已登录工作台会话 · 免填密钥",
    sessionDescTpl: "「{client}」请求访问「{server}」，请核对申请权限后一键确认：",
    clientLabel: "请求方",
    redirectLabel: "回调地址",
    scopesLabel: "申请权限",
    scopeReadTitle: "只读权限",
    scopeReadDesc: "读取已授权目录、会话与状态信息",
    scopeControlTitle: "完全控制",
    scopeControlDesc: "可执行命令、修改文件及调用控制类工具",
    approveBtn: "确认授权",
    denyBtn: "拒绝",
    denyingBtn: "正在拒绝...",
    errorCsrf: "页面验证已过期或来源校验未通过，请刷新后重试。",
    sessionFooter: "授权后可随时在工作台查看或撤销该连接。",
  },
  en: {
    pageTitle: "Authorize Connection · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "Authorize {client}",
    descKeyTpl: "Connecting to \"{server}\" — complete in two quick steps:",
    descPinTpl: "Connecting to \"{server}\". Enter the Control PIN configured in your LocalMCP desktop app.",
    fieldKeyLabel: "Connection key",
    fieldPinLabel: "Control PIN",
    placeholderKey: "Paste connection key or full MCP URL",
    placeholderPin: "Enter Control PIN",
    showBtn: "Show",
    hideBtn: "Hide",
    pasteBtn: "Paste",
    submitBtn: "Authorize connection",
    submittingBtn: "Authorizing...",
    errorKey: "Incorrect connection key. Check the active key in your LocalMCP desktop app and try again.",
    errorPin: "Incorrect Control PIN. Verify your LocalMCP settings and try again.",
    targetLabel: "Target host",
    deviceIdLabel: "Device ID",
    step1Pre: "Open LocalMCP \"01 Connect\" and click",
    step1Chip: "Copy Connector URL",
    step2Text: "Return here, click Paste below, and authorize",
    sessionBadge: "Signed in via workbench session · No key needed",
    sessionDescTpl: "\"{client}\" is requesting access to \"{server}\". Review the permissions below:",
    clientLabel: "Requester",
    redirectLabel: "Callback",
    scopesLabel: "Requested permissions",
    scopeReadTitle: "Read-only",
    scopeReadDesc: "Read authorized folders, sessions, and status info",
    scopeControlTitle: "Full control",
    scopeControlDesc: "Run commands, edit files, and invoke control tools",
    approveBtn: "Authorize",
    denyBtn: "Deny",
    denyingBtn: "Denying...",
    errorCsrf: "Session check expired or origin validation failed. Refresh and try again.",
    sessionFooter: "You can inspect or revoke this grant anytime from the workbench.",
  },
  ja: {
    pageTitle: "接続の許可 · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "{client} の接続を許可",
    descKeyTpl: "「{server}」へ接続します（2 ステップで完了）：",
    descPinTpl: "「{server}」へ接続します。LocalMCP に設定された制御 PIN を入力してください。",
    fieldKeyLabel: "接続キー",
    fieldPinLabel: "制御 PIN",
    placeholderKey: "接続キーまたは MCP URL を貼り付け",
    placeholderPin: "制御 PIN を入力",
    showBtn: "表示",
    hideBtn: "隠す",
    pasteBtn: "貼付",
    submitBtn: "認証して接続",
    submittingBtn: "認証中...",
    errorKey: "接続キーが一致しません。LocalMCP アプリで現在のキーを確認して再試行してください。",
    errorPin: "制御 PIN が一致しません。設定を確認して再試行してください。",
    targetLabel: "接続先ホスト",
    deviceIdLabel: "デバイス ID",
    step1Pre: "LocalMCP の「01 接続」を開き、クリック：",
    step1Chip: "接続URLをコピー",
    step2Text: "下の「貼付」を押して認証を完了",
    sessionBadge: "作業台セッションで認証済み・キー不要",
    sessionDescTpl: "「{client}」が「{server}」へのアクセスを要求しています。権限を確認して承認してください：",
    clientLabel: "リクエスト元",
    redirectLabel: "コールバック",
    scopesLabel: "要求された権限",
    scopeReadTitle: "読み取り専用",
    scopeReadDesc: "許可されたフォルダ・セッション・状態の読み取り",
    scopeControlTitle: "フルコントロール",
    scopeControlDesc: "コマンド実行・ファイル編集・制御ツールの呼び出し",
    approveBtn: "許可する",
    denyBtn: "拒否",
    denyingBtn: "拒否中...",
    errorCsrf: "ページの検証期限切れ、または送信元チェックに失敗しました。再読み込みしてください。",
    sessionFooter: "この許可はいつでも作業台から確認・取り消しできます。",
  },
  "zh-Hant": {
    pageTitle: "連線授權 · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "授權 {client} 連線本機",
    descKeyTpl: "即將接入「{server}」，兩步完成本機授權：",
    descPinTpl: "即將接入「{server}」。請輸入本機 LocalMCP 客戶端中設定的獨立控制授權碼。",
    fieldKeyLabel: "連線金鑰",
    fieldPinLabel: "控制授權碼",
    placeholderKey: "貼上連線金鑰或含 secret-key 的完整連結",
    placeholderPin: "輸入獨立控制授權碼",
    showBtn: "顯示",
    hideBtn: "隱藏",
    pasteBtn: "貼上",
    submitBtn: "確認授權",
    submittingBtn: "授權中...",
    errorKey: "連線金鑰不符，請開啟本機 LocalMCP 客戶端核對目前金鑰後重試。",
    errorPin: "控制授權碼不符，請核對本機設定後重試。",
    targetLabel: "目標裝置",
    deviceIdLabel: "裝置 ID",
    step1Pre: "開啟 LocalMCP「01 接入」，點擊",
    step1Chip: "複製連線位址",
    step2Text: "回到此頁點擊下方「貼上」並確認授權",
    sessionBadge: "已登入工作台工作階段 · 免填金鑰",
    sessionDescTpl: "「{client}」要求存取「{server}」，請核對申請權限後一鍵確認：",
    clientLabel: "請求方",
    redirectLabel: "回呼位址",
    scopesLabel: "申請權限",
    scopeReadTitle: "唯讀權限",
    scopeReadDesc: "讀取已授權目錄、工作階段與狀態資訊",
    scopeControlTitle: "完全控制",
    scopeControlDesc: "可執行指令、修改檔案及呼叫控制類工具",
    approveBtn: "確認授權",
    denyBtn: "拒絕",
    denyingBtn: "正在拒絕...",
    errorCsrf: "頁面驗證已過期或來源校驗未通過，請重新整理後重試。",
    sessionFooter: "授權後可隨時在工作台檢視或撤銷此連線。",
  },
  es: {
    pageTitle: "Autorizar conexión · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "Autorizar a {client}",
    descKeyTpl: "Conectando a \"{server}\" — completa 2 pasos:",
    descPinTpl: "Conectando a \"{server}\". Introduce el PIN de control de tu app LocalMCP.",
    fieldKeyLabel: "Clave de conexión",
    fieldPinLabel: "PIN de control",
    placeholderKey: "Pega la clave o URL MCP completa",
    placeholderPin: "Introduce el PIN de control",
    showBtn: "Mostrar",
    hideBtn: "Ocultar",
    pasteBtn: "Pegar",
    submitBtn: "Autorizar",
    submittingBtn: "Autorizando...",
    errorKey: "Clave incorrecta. Comprueba la clave activa en LocalMCP e inténtalo de nuevo.",
    errorPin: "PIN incorrecto. Revisa tu configuración de LocalMCP e inténtalo de nuevo.",
    targetLabel: "Equipo destino",
    deviceIdLabel: "ID de dispositivo",
    step1Pre: "Abre LocalMCP \"01 Conectar\" y pulsa",
    step1Chip: "Copiar URL",
    step2Text: "Vuelve aquí, pulsa Pegar abajo y autoriza",
    sessionBadge: "Sesión del panel activa · Sin clave",
    sessionDescTpl: "\"{client}\" solicita acceso a \"{server}\". Revisa los permisos antes de confirmar:",
    clientLabel: "Solicitante",
    redirectLabel: "Retorno",
    scopesLabel: "Permisos solicitados",
    scopeReadTitle: "Solo lectura",
    scopeReadDesc: "Leer carpetas, sesiones y estado autorizados",
    scopeControlTitle: "Control total",
    scopeControlDesc: "Ejecutar comandos, editar archivos y usar herramientas de control",
    approveBtn: "Autorizar",
    denyBtn: "Denegar",
    denyingBtn: "Denegando...",
    errorCsrf: "La validación caducó o el origen no es válido. Recarga e inténtalo de nuevo.",
    sessionFooter: "Puedes revisar o revocar este acceso en cualquier momento desde el panel.",
  },
  ko: {
    pageTitle: "연결 승인 · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "{client} 연결 승인",
    descKeyTpl: "\"{server}\"에 연결합니다. 2단계로 완료하세요:",
    descPinTpl: "\"{server}\"에 연결합니다. 데스크톱 LocalMCP의 제어 PIN을 입력하세요.",
    fieldKeyLabel: "연결 키",
    fieldPinLabel: "제어 PIN",
    placeholderKey: "연결 키 또는 전체 MCP URL 붙여넣기",
    placeholderPin: "제어 PIN 입력",
    showBtn: "표시",
    hideBtn: "숨기기",
    pasteBtn: "붙여넣기",
    submitBtn: "연결 승인",
    submittingBtn: "승인 중...",
    errorKey: "연결 키가 일치하지 않습니다. LocalMCP 앱에서 현재 키를 확인 후 다시 시도하세요.",
    errorPin: "제어 PIN이 일치하지 않습니다. 설정을 확인 후 다시 시도하세요.",
    targetLabel: "대상 호스트",
    deviceIdLabel: "기기 ID",
    step1Pre: "LocalMCP \"01 연결\"에서 클릭:",
    step1Chip: "연결 URL 복사",
    step2Text: "여기로 돌아와 아래 붙여넣기를 누르고 승인하세요",
    sessionBadge: "워크벤치 세션 로그인됨 · 키 입력 불필요",
    sessionDescTpl: "\"{client}\"이(가) \"{server}\" 접근을 요청합니다. 권한을 확인하고 승인하세요:",
    clientLabel: "요청 앱",
    redirectLabel: "콜백 주소",
    scopesLabel: "요청 권한",
    scopeReadTitle: "읽기 전용",
    scopeReadDesc: "허용된 폴더, 세션 및 상태 정보 읽기",
    scopeControlTitle: "전체 제어",
    scopeControlDesc: "명령 실행, 파일 수정 및 제어 도구 호출",
    approveBtn: "승인",
    denyBtn: "거부",
    denyingBtn: "거부 중...",
    errorCsrf: "페이지 검증이 만료되었거나 출처 확인에 실패했습니다. 새로고침 후 다시 시도하세요.",
    sessionFooter: "승인 후 언제든지 워크벤치에서 조회하거나 취소할 수 있습니다.",
  },
  fr: {
    pageTitle: "Autoriser la connexion · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "Autoriser {client}",
    descKeyTpl: "Connexion à \"{server}\" en deux étapes :",
    descPinTpl: "Connexion à \"{server}\". Saisissez le code PIN de votre app LocalMCP.",
    fieldKeyLabel: "Clé de connexion",
    fieldPinLabel: "PIN de contrôle",
    placeholderKey: "Collez la clé ou l'URL MCP complète",
    placeholderPin: "Saisissez le PIN de contrôle",
    showBtn: "Afficher",
    hideBtn: "Masquer",
    pasteBtn: "Coller",
    submitBtn: "Autoriser",
    submittingBtn: "Autorisation...",
    errorKey: "Clé invalide. Vérifiez la clé active dans LocalMCP et réessayez.",
    errorPin: "PIN invalide. Vérifiez vos réglages LocalMCP et réessayez.",
    targetLabel: "Hôte cible",
    deviceIdLabel: "ID appareil",
    step1Pre: "Ouvrez LocalMCP \"01 Connexion\" et cliquez sur",
    step1Chip: "Copier l'URL",
    step2Text: "Revenez ici, cliquez sur Coller et autorisez",
    sessionBadge: "Session du cockpit active · Sans clé",
    sessionDescTpl: "\"{client}\" demande l'accès à \"{server}\". Vérifiez les droits avant de confirmer :",
    clientLabel: "Demandeur",
    redirectLabel: "Redirection",
    scopesLabel: "Permissions demandées",
    scopeReadTitle: "Lecture seule",
    scopeReadDesc: "Lire les dossiers, sessions et états autorisés",
    scopeControlTitle: "Contrôle total",
    scopeControlDesc: "Exécuter des commandes, modifier des fichiers et appeler les outils de contrôle",
    approveBtn: "Autoriser",
    denyBtn: "Refuser",
    denyingBtn: "Refus...",
    errorCsrf: "La vérification a expiré ou l'origine est invalide. Actualisez puis réessayez.",
    sessionFooter: "Vous pouvez consulter ou révoquer cet accès à tout moment depuis le cockpit.",
  },
  de: {
    pageTitle: "Verbindung autorisieren · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "{client} autorisieren",
    descKeyTpl: "Verbindung zu \"{server}\" — in zwei Schritten:",
    descPinTpl: "Verbindung zu \"{server}\". Geben Sie die Steuer-PIN aus LocalMCP ein.",
    fieldKeyLabel: "Verbindungsschlüssel",
    fieldPinLabel: "Steuer-PIN",
    placeholderKey: "Schlüssel oder vollständige MCP-URL einfügen",
    placeholderPin: "Steuer-PIN eingeben",
    showBtn: "Zeigen",
    hideBtn: "Verbergen",
    pasteBtn: "Einfügen",
    submitBtn: "Autorisieren",
    submittingBtn: "Wird autorisiert...",
    errorKey: "Ungültiger Schlüssel. Prüfen Sie den aktiven Schlüssel in LocalMCP.",
    errorPin: "Ungültige PIN. Prüfen Sie Ihre LocalMCP-Einstellungen.",
    targetLabel: "Zielgerät",
    deviceIdLabel: "Geräte-ID",
    step1Pre: "Öffnen Sie LocalMCP \"01 Verbinden\" und klicken Sie auf",
    step1Chip: "URL kopieren",
    step2Text: "Unten auf Einfügen klicken und autorisieren",
    sessionBadge: "Per Cockpit-Sitzung angemeldet · Kein Schlüssel nötig",
    sessionDescTpl: "\"{client}\" fordert Zugriff auf \"{server}\" an. Prüfen Sie die Rechte:",
    clientLabel: "Anfragender",
    redirectLabel: "Rückruf",
    scopesLabel: "Angeforderte Rechte",
    scopeReadTitle: "Nur Lesen",
    scopeReadDesc: "Freigegebene Ordner, Sitzungen und Status lesen",
    scopeControlTitle: "Vollzugriff",
    scopeControlDesc: "Befehle ausführen, Dateien ändern und Steuerwerkzeuge nutzen",
    approveBtn: "Autorisieren",
    denyBtn: "Ablehnen",
    denyingBtn: "Wird abgelehnt...",
    errorCsrf: "Sicherheitsprüfung abgelaufen oder ungültige Herkunft. Bitte neu laden.",
    sessionFooter: "Diese Freigabe lässt sich jederzeit im Cockpit prüfen oder widerrufen.",
  },
  pt: {
    pageTitle: "Autorizar conexão · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "Autorizar {client}",
    descKeyTpl: "Conectando a \"{server}\" — conclua em dois passos:",
    descPinTpl: "Conectando a \"{server}\". Insira o PIN de controle do app LocalMCP.",
    fieldKeyLabel: "Chave de conexão",
    fieldPinLabel: "PIN de controle",
    placeholderKey: "Cole a chave ou URL MCP completa",
    placeholderPin: "Insira o PIN de controle",
    showBtn: "Mostrar",
    hideBtn: "Ocultar",
    pasteBtn: "Colar",
    submitBtn: "Autorizar",
    submittingBtn: "Autorizando...",
    errorKey: "Chave incorreta. Confira a chave ativa no app LocalMCP e tente novamente.",
    errorPin: "PIN incorreto. Confira suas configurações no LocalMCP e tente novamente.",
    targetLabel: "Host de destino",
    deviceIdLabel: "ID do dispositivo",
    step1Pre: "Abra o LocalMCP \"01 Conectar\" e clique em",
    step1Chip: "Copiar URL",
    step2Text: "Volte aqui, clique em Colar abaixo e autorize",
    sessionBadge: "Sessão do cockpit ativa · Sem chave",
    sessionDescTpl: "\"{client}\" solicita acesso a \"{server}\". Revise as permissões abaixo:",
    clientLabel: "Solicitante",
    redirectLabel: "Retorno",
    scopesLabel: "Permissões solicitadas",
    scopeReadTitle: "Somente leitura",
    scopeReadDesc: "Ler pastas, sessões e status autorizados",
    scopeControlTitle: "Controle total",
    scopeControlDesc: "Executar comandos, editar arquivos e usar ferramentas de controle",
    approveBtn: "Autorizar",
    denyBtn: "Recusar",
    denyingBtn: "Recusando...",
    errorCsrf: "A verificação expirou ou a origem é inválida. Recarregue e tente novamente.",
    sessionFooter: "Você pode consultar ou revogar este acesso a qualquer momento no cockpit.",
  },
};

const UI_I18N = {
  zh: {
    pageTitle: "LocalMCP · 远程工作台",
    brand: "LocalMCP · 远程工作台",
    headingTpl: "验证访问密钥",
    descKeyTpl: "即将接入「{server}」，两步完成工作台验证：",
    descPinTpl: "即将接入「{server}」，请输入访问密钥。",
    fieldKeyLabel: "访问密钥",
    fieldPinLabel: "访问密钥",
    placeholderKey: "粘贴连接密钥或带 secret-key 的完整链接",
    placeholderPin: "粘贴连接密钥或带 secret-key 的完整链接",
    showBtn: "显示",
    hideBtn: "隐藏",
    pasteBtn: "粘贴",
    submitBtn: "进入工作台",
    submittingBtn: "验证中...",
    errorKey: "密钥不正确，请核对后重试",
    errorPin: "密钥不正确，请核对后重试",
    sessionLinkHint: "已识别目标会话链接（该链接不含密钥），请粘贴桌面端『复制连接地址』或纯访问密钥以继续跳转",
    targetLabel: "目标设备",
    deviceIdLabel: "设备 ID",
    step1Pre: "打开 LocalMCP「01 接入」，点击",
    step1Chip: "复制连接地址",
    step2Text: "回到此页点击下方「粘贴」并进入工作台",
    langAuto: "自动",
    themeAuto: "自动",
    themeLight: "极昼·浅",
    themeDark: "曜黑·暗",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "自动（跟随系统）",
    themeLightHint: "极昼 · 浅 (ZENITH)",
    themeDarkHint: "曜黑 · 暗 (ECLIPSE)",
    themeSwitchTip: "外观：{current}，点击切换至{next}",
  },
  en: {
    pageTitle: "LocalMCP · Remote Cockpit",
    brand: "LocalMCP · Remote Cockpit",
    headingTpl: "Verify Access Key",
    descKeyTpl: "Connecting to \"{server}\" — complete in two quick steps:",
    descPinTpl: "Connecting to \"{server}\". Enter your access key.",
    fieldKeyLabel: "Secret key",
    fieldPinLabel: "Secret key",
    placeholderKey: "Paste connection key or full URL with secret-key",
    placeholderPin: "Paste connection key or full URL with secret-key",
    showBtn: "Show",
    hideBtn: "Hide",
    pasteBtn: "Paste",
    submitBtn: "Enter Cockpit",
    submittingBtn: "Verifying...",
    errorKey: "Invalid secret key, please check and try again",
    errorPin: "Invalid secret key, please check and try again",
    sessionLinkHint: "Session link detected (no access key included). Paste \"Copy Connector URL\" from LocalMCP desktop or your access key to continue.",
    targetLabel: "Target host",
    deviceIdLabel: "Device ID",
    step1Pre: "Open LocalMCP \"01 Connect\" and click",
    step1Chip: "Copy Connector URL",
    step2Text: "Return here, click Paste below, and open Cockpit",
    langAuto: "Auto",
    themeAuto: "Auto",
    themeLight: "Zenith",
    themeDark: "Eclipse",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "Auto (System)",
    themeLightHint: "Zenith · Light",
    themeDarkHint: "Eclipse · Dark",
    themeSwitchTip: "Theme: {current}, click to switch to {next}",
  },
  ja: {
    pageTitle: "LocalMCP · リモート作業台",
    brand: "LocalMCP · リモート作業台",
    headingTpl: "アクセスキーを確認",
    descKeyTpl: "「{server}」へ接続します（2 ステップで完了）：",
    descPinTpl: "「{server}」へ接続します。アクセスキーを入力してください。",
    fieldKeyLabel: "アクセスキー",
    fieldPinLabel: "アクセスキー",
    placeholderKey: "接続キーまたは secret-key 付き URL を貼り付け",
    placeholderPin: "接続キーまたは secret-key 付き URL を貼り付け",
    showBtn: "表示",
    hideBtn: "隠す",
    pasteBtn: "貼付",
    submitBtn: "作業台に入る",
    submittingBtn: "確認中...",
    errorKey: "アクセスキーが正しくありません。確認して再試行してください",
    errorPin: "アクセスキーが正しくありません。確認して再試行してください",
    sessionLinkHint: "セッションリンクを検出しました（キー未含）。デスクトップの「接続URLをコピー」またはアクセスキーを貼り付けて続行してください。",
    targetLabel: "接続先ホスト",
    deviceIdLabel: "デバイス ID",
    step1Pre: "LocalMCP の「01 接続」を開き、クリック：",
    step1Chip: "接続URLをコピー",
    step2Text: "下の「貼付」を押して作業台を開く",
    langAuto: "自動",
    themeAuto: "自動",
    themeLight: "白昼·明",
    themeDark: "曜黒·暗",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "自動（システム連動）",
    themeLightHint: "白昼 · 明 (ZENITH)",
    themeDarkHint: "曜黒 · 暗 (ECLIPSE)",
    themeSwitchTip: "外観: {current}（クリックで{next}へ切替）",
  },
  "zh-Hant": {
    pageTitle: "LocalMCP · 遠端工作台",
    brand: "LocalMCP · 遠端工作台",
    headingTpl: "驗證存取金鑰",
    descKeyTpl: "即將接入「{server}」，兩步完成工作台驗證：",
    descPinTpl: "即將接入「{server}」，請輸入存取金鑰。",
    fieldKeyLabel: "存取金鑰",
    fieldPinLabel: "存取金鑰",
    placeholderKey: "貼上連線金鑰或含 secret-key 的完整連結",
    placeholderPin: "貼上連線金鑰或含 secret-key 的完整連結",
    showBtn: "顯示",
    hideBtn: "隱藏",
    pasteBtn: "貼上",
    submitBtn: "進入工作台",
    submittingBtn: "驗證中...",
    errorKey: "金鑰不正確，請核對後重試",
    errorPin: "金鑰不正確，請核對後重試",
    sessionLinkHint: "已辨識目標工作階段連結（該連結不含金鑰），請貼上桌面端『複製連線位址』或純存取金鑰以繼續跳轉",
    targetLabel: "目標裝置",
    deviceIdLabel: "裝置 ID",
    step1Pre: "開啟 LocalMCP「01 接入」，點擊",
    step1Chip: "複製連線位址",
    step2Text: "回到此頁點擊下方「貼上」並進入工作台",
    langAuto: "自動",
    themeAuto: "自動",
    themeLight: "極晝·淺",
    themeDark: "曜黑·暗",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "自動（跟隨系統）",
    themeLightHint: "極晝 · 淺 (ZENITH)",
    themeDarkHint: "曜黑 · 暗 (ECLIPSE)",
    themeSwitchTip: "外觀：{current}，點擊切換至{next}",
  },
  es: {
    pageTitle: "LocalMCP · Taller Remoto",
    brand: "LocalMCP · Taller Remoto",
    headingTpl: "Verificar clave",
    descKeyTpl: "Conectando a \"{server}\" — completa 2 pasos:",
    descPinTpl: "Conectando a \"{server}\". Introduce tu clave de acceso.",
    fieldKeyLabel: "Clave de acceso",
    fieldPinLabel: "Clave de acceso",
    placeholderKey: "Pega la clave o URL con secret-key",
    placeholderPin: "Pega la clave o URL con secret-key",
    showBtn: "Mostrar",
    hideBtn: "Ocultar",
    pasteBtn: "Pegar",
    submitBtn: "Entrar al taller",
    submittingBtn: "Verificando...",
    errorKey: "Clave inválida, revísala e inténtalo de nuevo",
    errorPin: "Clave inválida, revísala e inténtalo de nuevo",
    sessionLinkHint: "Enlace de sesión detectado (sin clave). Pega \"Copiar URL\" desde LocalMCP desktop o tu clave.",
    targetLabel: "Equipo destino",
    deviceIdLabel: "ID de dispositivo",
    step1Pre: "Abre LocalMCP \"01 Conectar\" y pulsa",
    step1Chip: "Copiar URL",
    step2Text: "Vuelve aquí, pulsa Pegar abajo y entra",
    langAuto: "Auto",
    themeAuto: "Auto",
    themeLight: "Cenit",
    themeDark: "Eclipse",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "Auto (Sistema)",
    themeLightHint: "Cenit · Claro",
    themeDarkHint: "Eclipse · Oscuro",
    themeSwitchTip: "Tema: {current}, clic para cambiar a {next}",
  },
  ko: {
    pageTitle: "LocalMCP · 원격 워크벤치",
    brand: "LocalMCP · 원격 워크벤치",
    headingTpl: "액세스 키 확인",
    descKeyTpl: "\"{server}\"에 연결합니다. 2단계로 완료하세요:",
    descPinTpl: "\"{server}\"에 연결합니다. 액세스 키를 입력하세요.",
    fieldKeyLabel: "액세스 키",
    fieldPinLabel: "액세스 키",
    placeholderKey: "연결 키 또는 secret-key 포함 URL 붙여넣기",
    placeholderPin: "연결 키 또는 secret-key 포함 URL 붙여넣기",
    showBtn: "표시",
    hideBtn: "숨기기",
    pasteBtn: "붙여넣기",
    submitBtn: "워크벤치 열기",
    submittingBtn: "확인 중...",
    errorKey: "키가 올바르지 않습니다. 확인 후 다시 시도하세요",
    errorPin: "키가 올바르지 않습니다. 확인 후 다시 시도하세요",
    sessionLinkHint: "세션 링크를 감지했습니다(키 없음). 데스크톱의 \"연결 URL 복사\" 또는 액세스 키를 붙여넣으세요.",
    targetLabel: "대상 호스트",
    deviceIdLabel: "기기 ID",
    step1Pre: "LocalMCP \"01 연결\"에서 클릭:",
    step1Chip: "연결 URL 복사",
    step2Text: "여기로 돌아와 아래 붙여넣기를 누르고 열기",
    langAuto: "자동",
    themeAuto: "자동",
    themeLight: "제니스",
    themeDark: "이클립스",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "자동 (시스템)",
    themeLightHint: "제니스 · 라이트",
    themeDarkHint: "이클립스 · 다크",
    themeSwitchTip: "테마: {current}, 클릭하여 {next} 전환",
  },
  fr: {
    pageTitle: "LocalMCP · Cockpit Distant",
    brand: "LocalMCP · Cockpit Distant",
    headingTpl: "Vérifier la clé",
    descKeyTpl: "Connexion à \"{server}\" en deux étapes :",
    descPinTpl: "Connexion à \"{server}\". Saisissez votre clé d'accès.",
    fieldKeyLabel: "Clé secrète",
    fieldPinLabel: "Clé secrète",
    placeholderKey: "Collez la clé ou l'URL avec secret-key",
    placeholderPin: "Collez la clé ou l'URL avec secret-key",
    showBtn: "Afficher",
    hideBtn: "Masquer",
    pasteBtn: "Coller",
    submitBtn: "Ouvrir le Cockpit",
    submittingBtn: "Vérification...",
    errorKey: "Clé invalide, vérifiez et réessayez",
    errorPin: "Clé invalide, vérifiez et réessayez",
    sessionLinkHint: "Lien de session détecté (sans clé). Collez \"Copier l'URL\" depuis LocalMCP ou votre clé.",
    targetLabel: "Hôte cible",
    deviceIdLabel: "ID appareil",
    step1Pre: "Ouvrez LocalMCP \"01 Connexion\" et cliquez sur",
    step1Chip: "Copier l'URL",
    step2Text: "Revenez ici, cliquez sur Coller et ouvrez",
    langAuto: "Auto",
    themeAuto: "Auto",
    themeLight: "Zénith",
    themeDark: "Éclipse",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "Auto (Système)",
    themeLightHint: "Zénith · Clair",
    themeDarkHint: "Éclipse · Sombre",
    themeSwitchTip: "Thème : {current}, clic pour passer à {next}",
  },
  de: {
    pageTitle: "LocalMCP · Remote-Cockpit",
    brand: "LocalMCP · Remote-Cockpit",
    headingTpl: "Zugriffsschlüssel prüfen",
    descKeyTpl: "Verbindung zu \"{server}\" — in zwei Schritten:",
    descPinTpl: "Verbindung zu \"{server}\". Geben Sie Ihren Schlüssel ein.",
    fieldKeyLabel: "Zugriffsschlüssel",
    fieldPinLabel: "Zugriffsschlüssel",
    placeholderKey: "Schlüssel oder URL mit secret-key einfügen",
    placeholderPin: "Schlüssel oder URL mit secret-key einfügen",
    showBtn: "Zeigen",
    hideBtn: "Verbergen",
    pasteBtn: "Einfügen",
    submitBtn: "Cockpit öffnen",
    submittingBtn: "Prüfen...",
    errorKey: "Ungültiger Schlüssel, bitte prüfen und erneut versuchen",
    errorPin: "Ungültiger Schlüssel, bitte prüfen und erneut versuchen",
    sessionLinkHint: "Sitzungslink erkannt (ohne Schlüssel). Fügen Sie \"URL kopieren\" aus LocalMCP oder Ihren Schlüssel ein.",
    targetLabel: "Zielgerät",
    deviceIdLabel: "Geräte-ID",
    step1Pre: "Öffnen Sie LocalMCP \"01 Verbinden\" und klicken Sie auf",
    step1Chip: "URL kopieren",
    step2Text: "Unten auf Einfügen klicken und öffnen",
    langAuto: "Auto",
    themeAuto: "Auto",
    themeLight: "Zenit",
    themeDark: "Eklipse",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "Auto (System)",
    themeLightHint: "Zenit · Hell",
    themeDarkHint: "Eklipse · Dunkel",
    themeSwitchTip: "Design: {current}, klicken für {next}",
  },
  pt: {
    pageTitle: "LocalMCP · Cockpit Remoto",
    brand: "LocalMCP · Cockpit Remoto",
    headingTpl: "Verificar chave",
    descKeyTpl: "Conectando a \"{server}\" — conclua em dois passos:",
    descPinTpl: "Conectando a \"{server}\". Insira sua chave de acesso.",
    fieldKeyLabel: "Chave secreta",
    fieldPinLabel: "Chave secreta",
    placeholderKey: "Cole a chave ou URL com secret-key",
    placeholderPin: "Cole a chave ou URL com secret-key",
    showBtn: "Mostrar",
    hideBtn: "Ocultar",
    pasteBtn: "Colar",
    submitBtn: "Abrir Cockpit",
    submittingBtn: "Verificando...",
    errorKey: "Chave inválida, confira e tente novamente",
    errorPin: "Chave inválida, confira e tente novamente",
    sessionLinkHint: "Link de sessão detectado (sem chave). Cole \"Copiar URL\" do LocalMCP desktop ou sua chave.",
    targetLabel: "Host de destino",
    deviceIdLabel: "ID do dispositivo",
    step1Pre: "Abra o LocalMCP \"01 Conectar\" e clique em",
    step1Chip: "Copiar URL",
    step2Text: "Volte aqui, clique em Colar abaixo e abra",
    langAuto: "Auto",
    themeAuto: "Auto",
    themeLight: "Zênite",
    themeDark: "Eclipse",
    themeLightCode: "ZENITH",
    themeDarkCode: "ECLIPSE",
    themeAutoHint: "Auto (Sistema)",
    themeLightHint: "Zênite · Claro",
    themeDarkHint: "Eclipse · Escuro",
    themeSwitchTip: "Tema: {current}, clique para mudar para {next}",
  },
};

const SSR_LANG_OPTIONS = [
  ["zh", "简体中文"],
  ["zh-Hant", "繁體中文"],
  ["en", "English"],
  ["ja", "日本語"],
  ["es", "Español"],
  ["ko", "한국어"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["pt", "Português"],
];

export function normalizeSsrLang(raw, fallback = "") {
  const s = String(raw || "").trim().toLowerCase().replace(/_/g, "-");
  if (!s) return fallback;
  if (s === "auto") return "auto";
  if (s === "zh-tw" || s === "zh-hk" || s === "zh-mo" || s.startsWith("zh-hant")) return "zh-Hant";
  if (s.startsWith("zh")) return "zh";
  if (s.startsWith("ja")) return "ja";
  if (s.startsWith("es")) return "es";
  if (s.startsWith("ko")) return "ko";
  if (s.startsWith("fr")) return "fr";
  if (s.startsWith("de")) return "de";
  if (s.startsWith("pt")) return "pt";
  if (s.startsWith("en")) return "en";
  return fallback;
}

export function renderSsrLangSelectHtml({
  includeAuto = true,
  autoLabel = "Auto",
  selected = "auto",
  isTri = false,
} = {}) {
  const opts = [];
  if (includeAuto) {
    opts.push(`<option id="js-lang-opt-auto" value="auto"${selected === "auto" ? " selected" : ""}>${htmlEscape(autoLabel)}</option>`);
  }
  for (const [id, label] of SSR_LANG_OPTIONS) {
    opts.push(`<option value="${htmlEscape(id)}"${selected === id ? " selected" : ""}>${htmlEscape(label)}</option>`);
  }
  return `<div class="lang-seg${isTri ? " is-tri" : ""}">
        <span class="lang-seg-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg></span>
        <select class="lang-select" id="js-lang-select" aria-label="Language">${opts.join("")}</select>
        <span class="lang-seg-chev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
      </div>`;
}

export function getAuthSessionLinkHint(lang = "zh") {
  const dict = UI_I18N[lang] || UI_I18N.zh;
  return dict.sessionLinkHint;
}

export function detectAuthPageLanguage(req, explicitLang, uiLanguage) {
  const norm = (v) => {
    const hit = normalizeSsrLang(v, "");
    return hit && hit !== "auto" ? hit : "";
  };
  const fromQuery = norm(explicitLang);
  if (fromQuery) return { lang: fromQuery, hasExplicit: true };

  const accept = String(req?.headers?.["accept-language"] || "");
  if (accept) {
    const parts = accept.split(",").map((p) => p.split(";")[0].trim());
    for (const part of parts) {
      const hit = norm(part);
      if (hit) return { lang: hit, hasExplicit: false };
    }
  }
  const fromConfig = norm(uiLanguage);
  if (fromConfig) return { lang: fromConfig, hasExplicit: false };
  return { lang: "zh", hasExplicit: false };
}

export function renderAuthPageHtml({
  mode = "oauth",
  lang = "zh",
  langPref = "auto",
  hasExplicitLang = false,
  usePin = false,
  hasSession = false,
  scopes = [],
  redirectHost = "",
  hasError = false,
  errorKind = "",
  errorMessage = "",
  clientName = "MCP Client",
  serverName = "LocalMCP",
  hostDisplay = "",
  deviceId = "",
  hiddenFields = {},
  formAction = "/oauth/authorize",
}) {
  const isUi = mode === "ui";
  const isSessionOAuth = !isUi && Boolean(hasSession);
  const normalizedScopes = Array.isArray(scopes)
    ? Array.from(new Set(scopes.filter((s) => s === "local.read" || s === "local.control")))
    : [];
  const dict = isUi ? UI_I18N : OAUTH_I18N;
  const normIn = normalizeSsrLang(lang, "");
  const resolvedLang = dict[lang] ? lang : (dict[normIn] ? normIn : "zh");
  const t = dict[resolvedLang];
  const heading = t.headingTpl.replace("{client}", clientName);
  const desc = isSessionOAuth
    ? t.sessionDescTpl.replace("{client}", clientName).replace("{server}", serverName)
    : (usePin ? t.descPinTpl : t.descKeyTpl).replace("{server}", serverName);
  const fieldLabel = usePin ? t.fieldPinLabel : t.fieldKeyLabel;
  const placeholder = usePin ? t.placeholderPin : t.placeholderKey;
  const errText = errorMessage || (errorKind === "csrf" ? t.errorCsrf : (usePin ? t.errorPin : t.errorKey));
  const effectiveHostDisplay = hostDisplay || (isUi ? serverName || "LocalMCP" : "");

  const hiddenInputs = Object.entries(hiddenFields)
    .map(([k, v]) => `<input type="hidden" name="${htmlEscape(k)}" value="${htmlEscape(v)}" />`)
    .join("\n      ");

  const i18nPayload = JSON.stringify(dict).replaceAll("</", "<\\/");

  const prefNorm = normalizeSsrLang(langPref, "auto");
  const normalizedPref = ["auto", "zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"].includes(prefNorm)
    ? prefNorm
    : "auto";

  const metaPayload = JSON.stringify({
    mode: isUi ? "ui" : "oauth",
    lang: resolvedLang,
    langPref: isUi ? normalizedPref : resolvedLang,
    hasExplicitLang: Boolean(hasExplicitLang),
    usePin: Boolean(usePin),
    hasSession: isSessionOAuth,
    scopes: normalizedScopes,
    hasError: Boolean(hasError),
    errorKind: String(errorKind || ""),
    clientName: String(clientName || "MCP Client"),
    serverName: String(serverName || "LocalMCP"),
  }).replaceAll("</", "<\\/");

  const scopeListHtml = !isUi && normalizedScopes.length > 0
    ? `<div class="scope-box">
          <div class="scope-box-title" id="js-scopes-label">${htmlEscape(t.scopesLabel)}</div>
          ${normalizedScopes.map((sc) => {
            const isControl = sc === "local.control";
            const titleId = isControl ? "js-scope-control-title" : "js-scope-read-title";
            const descId = isControl ? "js-scope-control-desc" : "js-scope-read-desc";
            const titleTxt = isControl ? t.scopeControlTitle : t.scopeReadTitle;
            const descTxt = isControl ? t.scopeControlDesc : t.scopeReadDesc;
            return `<div class="scope-item${isControl ? " is-control" : ""}">
            <div class="scope-head">
              <span class="scope-title" id="${titleId}">${htmlEscape(titleTxt)}</span>
              <span class="scope-tag">${htmlEscape(sc)}</span>
            </div>
            <div class="scope-desc" id="${descId}">${htmlEscape(descTxt)}</div>
          </div>`;
          }).join("\n          ")}
        </div>`
    : "";

  const uiHeadThemeInit = isUi
    ? `<meta name="theme-color" content="#151412" />
  <script>
    (function () {
      try {
        var raw = localStorage.getItem("lmcp_ui_theme");
        var mode = raw === "auto" || raw === "light" || raw === "dark" ? raw : "auto";
        var mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
        var isDark = mode === "dark" || (mode === "auto" && Boolean(mq && mq.matches));
        var root = document.documentElement;
        root.classList.toggle("dark", isDark);
        root.dataset.themeMode = mode;
        root.style.colorScheme = isDark ? "dark" : "light";
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content", isDark ? "#151412" : "#ffffff");
      } catch (e) {}
    })();
  </script>`
    : "";

  const topbarRightHtml = isUi
    ? `<button type="button" class="theme-btn" id="js-theme-btn" data-theme-mode="auto" title="${htmlEscape(t.themeAutoHint)}" aria-label="${htmlEscape(t.themeAutoHint)}">
            <span class="theme-icon" id="js-theme-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg>
            </span>
            <span id="js-theme-label">${htmlEscape(t.themeAuto)}</span>
            <span class="theme-dots" id="js-theme-dots" aria-hidden="true">
              <span class="theme-dot is-active"></span><span class="theme-dot"></span><span class="theme-dot"></span>
            </span>
          </button>`
    : renderSsrLangSelectHtml({ includeAuto: false, selected: resolvedLang, isTri: true });

  const subbarHtml = isUi
    ? `<div class="subbar">
        <span class="subbar-code" id="js-theme-code">// ${htmlEscape(t.themeLightCode)}</span>
        ${renderSsrLangSelectHtml({ includeAuto: true, autoLabel: t.langAuto, selected: normalizedPref, isTri: false })}
      </div>`
    : "";

  const formAttrs = isUi
    ? `method="POST" action="/api/ui/login" id="js-auth-form"`
    : `method="POST" action="${htmlEscape(formAction)}" id="js-auth-form"`;

  return `<!doctype html>
<html lang="${resolvedLang === "zh" ? "zh-CN" : htmlEscape(resolvedLang)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="referrer" content="${isSessionOAuth ? "same-origin" : "no-referrer"}" />
  <title>${htmlEscape(t.pageTitle)}</title>
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="icon" href="/favicon.png" type="image/png" sizes="192x192" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  ${uiHeadThemeInit}
  <style>
    :root {
      color-scheme: light;
      --bg: #f5f4f1;
      --surface: #ffffff;
      --fg: #161513;
      --muted-fg: #666159;
      --muted-bg: #eeece6;
      --border: rgba(22, 21, 19, 0.13);
      --input-border: rgba(22, 21, 19, 0.24);
      --accent: #e0ac42;
      --accent-ink: #16130d;
      --primary-bg: #161513;
      --primary-fg: #f8f7f4;
      --dot-inactive: rgba(22, 21, 19, 0.22);
      --err: #d13838;
      --err-bg: rgba(209, 56, 56, 0.07);
      --grid-line: rgba(22, 21, 19, 0.028);
      --hatch-line: rgba(22, 21, 19, 0.045);
      --shadow: 0 10px 28px -14px rgba(22, 21, 19, 0.12);
      --grid-unit: 64px;
      --grid-gap: 8px;
      --btn-h: 32px;
      --btn-mod-w: 128px;
      --font-sans: "Segoe UI Variable", "Segoe UI", "PingFang SC", "Hiragino Sans", "Microsoft YaHei UI", system-ui, sans-serif;
      --font-mono: "Cascadia Mono", "SFMono-Regular", "Consolas", monospace;
    }
    html.dark {
      color-scheme: dark;
      --bg: #111110;
      --surface: #191815;
      --fg: #f2efe9;
      --muted-fg: #9e988e;
      --muted-bg: #23211d;
      --border: rgba(242, 239, 233, 0.11);
      --input-border: rgba(242, 239, 233, 0.18);
      --accent: #dfb053;
      --accent-ink: #16130d;
      --primary-bg: #dfb053;
      --primary-fg: #16130d;
      --dot-inactive: rgba(242, 239, 233, 0.22);
      --err: #e55353;
      --err-bg: rgba(229, 83, 83, 0.12);
      --grid-line: rgba(242, 239, 233, 0.022);
      --hatch-line: rgba(242, 239, 233, 0.04);
      --shadow: 0 14px 34px -14px rgba(0, 0, 0, 0.72);
    }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme-mode="light"]) {
        color-scheme: dark;
        --bg: #111110;
        --surface: #191815;
        --fg: #f2efe9;
        --muted-fg: #9e988e;
        --muted-bg: #23211d;
        --border: rgba(242, 239, 233, 0.11);
        --input-border: rgba(242, 239, 233, 0.18);
        --accent: #dfb053;
        --accent-ink: #16130d;
        --primary-bg: #dfb053;
        --primary-fg: #16130d;
        --dot-inactive: rgba(242, 239, 233, 0.22);
        --err: #e55353;
        --err-bg: rgba(229, 83, 83, 0.12);
        --grid-line: rgba(242, 239, 233, 0.022);
        --hatch-line: rgba(242, 239, 233, 0.04);
        --shadow: 0 14px 34px -14px rgba(0, 0, 0, 0.72);
      }
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      min-height: 100%;
      font-family: var(--font-sans);
      background-color: var(--bg);
      background-image:
        linear-gradient(to right, var(--grid-line) 1px, transparent 1px),
        linear-gradient(to bottom, var(--grid-line) 1px, transparent 1px);
      background-size: 24px 24px;
      color: var(--fg);
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: calc(24px + env(safe-area-inset-top, 0px)) 16px calc(24px + env(safe-area-inset-bottom, 0px));
    }
    .sheet {
      width: 100%;
      max-width: 440px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-top: 2px solid var(--accent);
      border-radius: 3px;
      box-shadow: var(--shadow);
      overflow: hidden;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 20px;
      border-bottom: 1px solid var(--border);
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--fg);
    }
    .brand span:last-child {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .brand-mark { width: 20px; height: 20px; flex-shrink: 0; }
    .subbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 20px;
      border-bottom: 1px solid var(--border);
      background-color: var(--muted-bg);
      background-image: repeating-linear-gradient(
        -45deg,
        transparent 0,
        transparent 6px,
        var(--hatch-line) 6px,
        var(--hatch-line) 7px
      );
    }
    .subbar-code {
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.04em;
      color: var(--muted-fg);
      white-space: nowrap;
    }
    .theme-btn {
      appearance: none;
      width: var(--btn-mod-w);
      height: var(--btn-h);
      padding: 0 7px;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--muted-bg);
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 13px;
      font-weight: 500;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      transition: border-color 140ms ease, background-color 140ms ease;
    }
    .theme-btn span:not(.theme-dots) {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .theme-btn:hover {
      border-color: var(--accent);
    }
    .theme-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--muted-fg);
    }
    .theme-icon svg {
      width: 14px;
      height: 14px;
    }
    .theme-dots {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .theme-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--dot-inactive);
    }
    .theme-dot.is-active {
      background: var(--accent);
    }
    .lang-seg {
      position: relative;
      display: inline-flex;
      align-items: center;
      width: calc(var(--grid-unit) * 4);
      height: var(--btn-h);
      border: 1px solid var(--border);
      border-radius: 2px;
      overflow: hidden;
      background: var(--muted-bg);
      flex-shrink: 0;
      transition: border-color 140ms ease;
    }
    .lang-seg:hover,
    .lang-seg:focus-within {
      border-color: var(--accent);
    }
    .lang-seg.is-tri {
      width: calc(var(--grid-unit) * 3);
    }
    .lang-seg-icon,
    .lang-seg-chev {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      pointer-events: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--muted-fg);
    }
    .lang-seg-icon { left: 9px; }
    .lang-seg-chev { right: 9px; }
    .lang-seg-icon svg,
    .lang-seg-chev svg {
      width: 14px;
      height: 14px;
    }
    .lang-select {
      appearance: none;
      -webkit-appearance: none;
      width: 100%;
      height: 100%;
      min-width: 0;
      border: 0;
      background: transparent;
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 13px;
      font-weight: 500;
      line-height: 1.2;
      padding: 0 28px 0 30px;
      cursor: pointer;
      outline: none;
      text-overflow: ellipsis;
    }
    .lang-select option {
      background: var(--surface);
      color: var(--fg);
    }
    .body {
      padding: 22px 20px 20px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.02em;
      line-height: 1.3;
      color: var(--fg);
    }
    .desc {
      margin: 0 0 16px;
      font-size: 14px;
      line-height: 1.55;
      color: var(--muted-fg);
    }
    .host-meta {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      margin-bottom: 16px;
      border: 1px solid var(--border);
      border-radius: 3px;
      background: var(--muted-bg);
    }
    .host-avatar {
      width: 36px;
      height: 36px;
      border-radius: 3px;
      background: var(--accent);
      color: var(--accent-ink);
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .host-info {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .host-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      font-size: 13px;
    }
    .host-label {
      color: var(--muted-fg);
      flex-shrink: 0;
    }
    .host-val {
      font-family: var(--font-mono);
      color: var(--fg);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    label.field-label {
      display: block;
      margin-bottom: 7px;
      font-size: 14px;
      font-weight: 600;
      color: var(--fg);
    }
    .input-row {
      display: flex;
      align-items: stretch;
      gap: 8px;
    }
    .input-group {
      position: relative;
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
    }
    input.key-input {
      width: 100%;
      height: 38px;
      padding: 0 38px 0 11px;
      border: 1px solid var(--input-border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font-mono);
      font-size: 14px;
      outline: none;
      transition: border-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    input.key-input::placeholder {
      font-family: var(--font-sans);
      color: var(--muted-fg);
      opacity: 0.78;
    }
    input.key-input:focus {
      border-color: var(--accent);
    }
    input.key-input[aria-invalid="true"] {
      border-color: var(--err);
    }
    .eye-btn {
      position: absolute;
      right: 4px;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 0;
      border-radius: 2px;
      background: transparent;
      color: var(--muted-fg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: color 120ms ease, background-color 120ms ease;
    }
    .eye-btn:hover {
      color: var(--fg);
      background: var(--muted-bg);
    }
    .paste-btn {
      width: var(--btn-mod-w);
      height: 38px;
      padding: 0 12px;
      border: 1px solid var(--input-border);
      border-radius: 2px;
      background: var(--surface);
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 13.5px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease, transform 80ms ease;
    }
    .paste-btn:hover {
      border-color: var(--accent);
      background: var(--muted-bg);
    }
    .paste-btn:active {
      transform: translateY(1px);
    }
    .paste-btn svg,
    .eye-btn svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
    }
    .err-box {
      margin-top: 10px;
      padding: 9px 11px;
      border-left: 2px solid var(--err);
      border-radius: 2px;
      background: var(--err-bg);
      color: var(--err);
      font-size: 13px;
      line-height: 1.45;
    }
    .err-box.is-info {
      border-left-color: var(--accent);
      background: rgba(224, 172, 66, 0.12);
      color: var(--fg);
    }
    .err-box[hidden] {
      display: none;
    }
    .submit-btn {
      margin-top: 18px;
      width: 100%;
      height: 38px;
      border: 1px solid rgba(22, 21, 19, 0.14);
      border-radius: 2px;
      background: var(--primary-bg);
      color: var(--primary-fg);
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .submit-btn:hover:not(:disabled) {
      opacity: 0.92;
    }
    .submit-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
    .step-list {
      margin: 0 0 16px;
      padding: 10px 0 10px 12px;
      border-left: 2px solid var(--accent);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .step-item {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--muted-fg);
    }
    .step-num {
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 700;
      color: var(--fg);
      opacity: 0.72;
    }
    .step-chip {
      display: inline-flex;
      align-items: center;
      padding: 1px 8px;
      border-radius: 2px;
      background: var(--accent);
      color: var(--accent-ink);
      font-size: 13px;
      font-weight: 700;
      line-height: 1.5;
      animation: step-chip-pulse 3.2s ease-in-out infinite;
    }
    @keyframes step-chip-pulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(224, 172, 66, 0); }
      50% { box-shadow: 0 0 0 3px rgba(224, 172, 66, 0.28); }
    }
    @media (prefers-reduced-motion: reduce) {
      .step-chip { animation: none; }
    }
    .session-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 12px;
      padding: 4px 10px;
      border: 1px solid rgba(34, 139, 87, 0.32);
      border-radius: 2px;
      background: rgba(34, 139, 87, 0.1);
      color: #166534;
      font-size: 13px;
      font-weight: 600;
      line-height: 1.4;
    }
    html.dark .session-badge {
      border-color: rgba(74, 222, 128, 0.32);
      background: rgba(34, 197, 94, 0.14);
      color: #86efac;
    }
    .req-meta {
      margin: 0 0 12px;
      padding: 10px 12px;
      border: 1px solid var(--input-border);
      border-radius: 2px;
      background: var(--muted-bg);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .req-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      font-size: 13px;
      line-height: 1.45;
    }
    .req-label {
      color: var(--muted-fg);
      flex-shrink: 0;
    }
    .req-val {
      color: var(--fg);
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 600;
      text-align: right;
      word-break: break-all;
    }
    .scope-box {
      margin: 0 0 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .scope-box-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--muted-fg);
    }
    .scope-item {
      padding: 9px 11px;
      border: 1px solid var(--input-border);
      border-left: 2px solid var(--fg);
      border-radius: 2px;
      background: var(--surface);
    }
    .scope-item.is-control {
      border-left-color: var(--accent);
      background: rgba(224, 172, 66, 0.08);
    }
    .scope-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .scope-title {
      font-size: 13px;
      font-weight: 700;
      color: var(--fg);
    }
    .scope-tag {
      font-family: var(--font-mono);
      font-size: 13px;
      padding: 1px 6px;
      border-radius: 2px;
      background: var(--muted-bg);
      color: var(--muted-fg);
    }
    .scope-item.is-control .scope-tag {
      background: var(--accent);
      color: var(--accent-ink);
      font-weight: 700;
    }
    .scope-desc {
      margin-top: 3px;
      font-size: 13px;
      line-height: 1.45;
      color: var(--muted-fg);
    }
    .action-row {
      margin-top: 16px;
      display: flex;
      gap: 10px;
    }
    .action-row .submit-btn {
      margin-top: 0;
      flex: 1;
    }
    .deny-btn {
      flex: 0 0 auto;
      min-width: 96px;
      height: 38px;
      padding: 0 16px;
      border: 1px solid var(--input-border);
      border-radius: 2px;
      background: var(--surface);
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease;
    }
    .deny-btn:hover:not(:disabled) {
      border-color: var(--err);
      color: var(--err);
      background: var(--err-bg);
    }
    .deny-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
    .session-footer {
      margin: 12px 0 0;
      font-size: 13px;
      line-height: 1.45;
      color: var(--muted-fg);
    }
    @media (max-width: 440px) {
      .wrap { padding: calc(14px + env(safe-area-inset-top, 0px)) 10px calc(14px + env(safe-area-inset-bottom, 0px)); }
      .topbar, .subbar { padding-left: 14px; padding-right: 14px; }
      .subbar { flex-wrap: wrap; row-gap: 8px; }
      .subbar .lang-seg { width: 100%; }
      .body { padding: 18px 14px 16px; }
      input.key-input { font-size: 16px; }
    }
  </style>
</head>
<body>
  <main class="wrap">
    <section class="sheet">
      <header class="topbar">
        <span class="brand">
          <img class="brand-mark" src="/assets/icon.svg" alt="" />
          <span id="js-brand">${htmlEscape(t.brand)}</span>
        </span>
        ${topbarRightHtml}
      </header>
      ${subbarHtml}
      <div class="body">
        ${isSessionOAuth ? `<div class="session-badge" id="js-session-badge">${htmlEscape(t.sessionBadge)}</div>` : ""}
        <h1 id="js-heading">${htmlEscape(heading)}</h1>
        <p class="desc" id="js-desc">${htmlEscape(desc)}</p>
        ${!isSessionOAuth && !usePin ? `<div class="step-list">
          <div class="step-item">
            <span class="step-num">01</span>
            <span id="js-step1-pre">${htmlEscape(t.step1Pre)}</span>
            <span class="step-chip" id="js-step1-chip">${htmlEscape(t.step1Chip)}</span>
          </div>
          <div class="step-item">
            <span class="step-num">02</span>
            <span id="js-step2-text">${htmlEscape(t.step2Text)}</span>
          </div>
        </div>` : ""}
        ${effectiveHostDisplay || deviceId ? `<div class="host-meta"><span class="host-avatar" aria-hidden="true">${htmlEscape(String(effectiveHostDisplay || serverName || "PC").slice(0, 2).toUpperCase())}</span><div class="host-info">${effectiveHostDisplay ? `<div class="host-row"><span class="host-label" id="js-host-label">${htmlEscape(t.targetLabel)}</span><span class="host-val">${htmlEscape(effectiveHostDisplay)}</span></div>` : ""}${deviceId ? `<div class="host-row"><span class="host-label" id="js-device-id-label">${htmlEscape(t.deviceIdLabel)}</span><span class="host-val" id="js-device-id-val">${htmlEscape(deviceId)}</span></div>` : ""}</div></div>` : ""}
        ${isSessionOAuth ? `<div class="req-meta">
          <div class="req-row"><span class="req-label" id="js-client-label">${htmlEscape(t.clientLabel)}</span><span class="req-val">${htmlEscape(clientName)}</span></div>
          ${redirectHost ? `<div class="req-row"><span class="req-label" id="js-redirect-label">${htmlEscape(t.redirectLabel)}</span><span class="req-val">${htmlEscape(redirectHost)}</span></div>` : ""}
        </div>` : ""}
        ${scopeListHtml}
        <form ${formAttrs}>
      ${hiddenInputs}
          <input type="hidden" name="lang" id="js-lang-input" value="${htmlEscape(resolvedLang)}" />
          ${isSessionOAuth ? `<div class="err-box" role="alert" id="js-err-box"${hasError ? "" : " hidden"}>${hasError ? htmlEscape(errText) : ""}</div>
          <div class="action-row">
            <button type="submit" class="deny-btn" id="js-deny-btn" name="approve" value="0">${htmlEscape(t.denyBtn)}</button>
            <button type="submit" class="submit-btn" id="js-submit-btn" name="approve" value="1">${htmlEscape(t.approveBtn)}</button>
          </div>
          <p class="session-footer" id="js-session-footer">${htmlEscape(t.sessionFooter)}</p>` : `<label class="field-label" for="js-pin-input" id="js-field-label">${htmlEscape(fieldLabel)}</label>
          <div class="input-row">
            <div class="input-group">
              <input
                id="js-pin-input"
                class="key-input"
                type="password"
                name="pin"
                required
                autofocus
                autocomplete="off"
                spellcheck="false"
                aria-invalid="${hasError ? "true" : "false"}"
                placeholder="${htmlEscape(placeholder)}"
              />
              <button
                type="button"
                class="eye-btn"
                id="js-reveal-btn"
                aria-label="${htmlEscape(t.showBtn)}"
                title="${htmlEscape(t.showBtn)}"
              >
                <svg id="js-eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/>
                  <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/>
                  <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/>
                  <line x1="2" x2="22" y1="2" y2="22"/>
                </svg>
              </button>
            </div>
            <button type="button" class="paste-btn" id="js-paste-btn">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect width="8" height="4" x="8" y="2" rx="1" ry="1"/>
                <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
              </svg>
              <span id="js-paste-text">${htmlEscape(t.pasteBtn)}</span>
            </button>
          </div>
          <div class="err-box" role="alert" id="js-err-box"${hasError ? "" : " hidden"}>${hasError ? htmlEscape(errText) : ""}</div>
          <button type="submit" class="submit-btn" id="js-submit-btn">${htmlEscape(t.submitBtn)}</button>`}
        </form>
      </div>
    </section>
  </main>
  <script>
    (function () {
      var I18N = ${i18nPayload};
      var META = ${metaPayload};
      var isUi = META.mode === "ui";
      var input = document.getElementById("js-pin-input");
      var revealBtn = document.getElementById("js-reveal-btn");
      var langInput = document.getElementById("js-lang-input");
      var errBox = document.getElementById("js-err-box");
      var submitBtn = document.getElementById("js-submit-btn");
      var revealed = false;
      var submitting = false;
      var customErrText = "";
      var noticeKind = META.hasError ? "error" : "";
      var REDIRECT_STORAGE_KEY = "lmcp_auth_next_path";
      var pendingRedirectTarget = "";

      function sanitizeRedirectPath(rawPath) {
        var s = String(rawPath || "").trim();
        if (!s || /[\\r\\n\\0\\\\]/.test(s) || s.indexOf("//") === 0) return "";
        try {
          var u = new URL(s, "https://local.invalid");
          if (u.origin !== "https://local.invalid") return "";
          if (!/^\\/remote\\/chat(?:\\/|$)/i.test(u.pathname) || u.pathname.indexOf("//") === 0) return "";
          u.searchParams.delete("secret-key");
          u.searchParams.delete("secret_key");
          u.searchParams.delete("key");
          return u.pathname + u.search;
        } catch (_) {
          return "";
        }
      }

      function savePendingRedirect(path) {
        var safe = sanitizeRedirectPath(path);
        if (!safe) return "";
        pendingRedirectTarget = safe;
        try { sessionStorage.setItem(REDIRECT_STORAGE_KEY, safe); } catch (_) {}
        return safe;
      }

      function readPendingRedirect() {
        if (pendingRedirectTarget) return sanitizeRedirectPath(pendingRedirectTarget);
        try {
          return sanitizeRedirectPath(sessionStorage.getItem(REDIRECT_STORAGE_KEY) || "");
        } catch (_) {
          return "";
        }
      }

      function clearPendingRedirect() {
        pendingRedirectTarget = "";
        try { sessionStorage.removeItem(REDIRECT_STORAGE_KEY); } catch (_) {}
      }

      function extractSessionLinkPath(val) {
        var s = String(val || "").trim();
        if (!s) return "";
        var candidate = "";
        if (/^https?:\\/\\//i.test(s)) {
          candidate = s.split(/\\s+/)[0];
        } else if (/^\\/remote\\/chat(?:\\/|[?#]|$)/i.test(s)) {
          candidate = s.split(/\\s+/)[0];
        } else {
          var m = s.match(/https?:\\/\\/[^\\s"'<>]+\\/remote\\/chat(?:[\\/?#][^\\s"'<>]*)?/i);
          if (m && m[0]) candidate = m[0].replace(/[),.;!?]+$/, "");
        }
        if (!candidate) return "";
        try {
          var u = /^https?:\\/\\//i.test(candidate) ? new URL(candidate) : new URL(candidate, "https://local.invalid");
          return sanitizeRedirectPath(u.pathname + u.search);
        } catch (_) {
          return "";
        }
      }

      function extractEmbeddedKey(val) {
        var s = String(val || "").trim();
        if (!s) return "";
        if (/^https?:\\/\\//i.test(s) || /(?:^|[?&#])(?:secret-key|secret_key|key|k)=/i.test(s) || s.indexOf("secret-key=") !== -1) {
          try {
            var u = new URL(/^https?:\\/\\//i.test(s) ? s : "https://local.invalid/" + s.replace(/^\\/+/, ""));
            var qk = u.searchParams.get("secret-key") || u.searchParams.get("secret_key") || u.searchParams.get("key");
            if (qk && qk.trim()) return qk.trim();
            if (u.hash && u.hash.charAt(0) === "#") {
              var hp = new URLSearchParams(u.hash.slice(1));
              var hk = hp.get("k") || hp.get("secret-key") || hp.get("key");
              if (hk && hk.trim()) return hk.trim();
            }
          } catch (_) {
            var m = s.match(/(?:^|[?&#])(?:secret-key|secret_key|key|k)=([^&#\\s]+)/i);
            if (m && m[1]) {
              try { return decodeURIComponent(m[1]).trim(); } catch (__) { return m[1].trim(); }
            }
          }
        }
        return "";
      }

      function extractKey(val) {
        var s = String(val || "").trim();
        if (!s) return s;
        return extractEmbeddedKey(s) || s;
      }

      function normLang(raw) {
        var s = String(raw || "").trim().toLowerCase().replace(/_/g, "-");
        if (!s) return "";
        if (s === "auto") return "auto";
        if (s === "zh-tw" || s === "zh-hk" || s === "zh-mo" || s.indexOf("zh-hant") === 0) return "zh-Hant";
        if (s.indexOf("zh") === 0) return "zh";
        if (s.indexOf("ja") === 0) return "ja";
        if (s.indexOf("es") === 0) return "es";
        if (s.indexOf("ko") === 0) return "ko";
        if (s.indexOf("fr") === 0) return "fr";
        if (s.indexOf("de") === 0) return "de";
        if (s.indexOf("pt") === 0) return "pt";
        if (s.indexOf("en") === 0) return "en";
        return "";
      }

      function detectNavigatorLang() {
        var list = typeof navigator !== "undefined"
          ? (Array.isArray(navigator.languages) && navigator.languages.length ? navigator.languages : (navigator.language ? [navigator.language] : []))
          : [];
        for (var i = 0; i < list.length; i++) {
          var hit = normLang(list[i]);
          if (hit && hit !== "auto") return hit;
        }
        return "";
      }

      var THEME_ORDER = ["auto", "light", "dark"];
      var THEME_ICONS = {
        auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg>',
        light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
        dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>'
      };

      function readThemeMode() {
        try {
          var v = localStorage.getItem("lmcp_ui_theme");
          if (v === "auto" || v === "light" || v === "dark") return v;
        } catch (_) {}
        return "auto";
      }

      var mqDark = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
      var currentThemeMode = isUi ? readThemeMode() : "auto";

      function syncThemeUi() {
        if (!isUi) return;
        var mode = currentThemeMode;
        var isDark = mode === "dark" || (mode === "auto" && Boolean(mqDark && mqDark.matches));
        var root = document.documentElement;
        root.classList.toggle("dark", isDark);
        root.dataset.themeMode = mode;
        root.style.colorScheme = isDark ? "dark" : "light";
        var metaTheme = document.querySelector('meta[name="theme-color"]');
        if (metaTheme) metaTheme.setAttribute("content", isDark ? "#151412" : "#ffffff");

        var d = I18N[META.lang] || I18N.zh;
        var code = isDark ? (d.themeDarkCode || "ECLIPSE") : (d.themeLightCode || "ZENITH");
        var codeEl = document.getElementById("js-theme-code");
        if (codeEl) codeEl.textContent = "// " + code;

        var themeBtn = document.getElementById("js-theme-btn");
        if (themeBtn) {
          themeBtn.setAttribute("data-theme-mode", mode);
          var labels = { auto: d.themeAuto || "Auto", light: d.themeLight || "Zenith", dark: d.themeDark || "Eclipse" };
          var hints = { auto: d.themeAutoHint || labels.auto, light: d.themeLightHint || labels.light, dark: d.themeDarkHint || labels.dark };
          var next = THEME_ORDER[(THEME_ORDER.indexOf(mode) + 1) % THEME_ORDER.length];
          var tip = (d.themeSwitchTip || "{current} -> {next}").replace("{current}", hints[mode]).replace("{next}", hints[next]);
          themeBtn.setAttribute("title", tip);
          themeBtn.setAttribute("aria-label", tip);
          var lblEl = document.getElementById("js-theme-label");
          if (lblEl) lblEl.textContent = labels[mode];
          var iconEl = document.getElementById("js-theme-icon");
          if (iconEl) iconEl.innerHTML = THEME_ICONS[mode] || THEME_ICONS.auto;
          var dotsWrap = document.getElementById("js-theme-dots");
          if (dotsWrap) {
            var dots = dotsWrap.querySelectorAll(".theme-dot");
            for (var i = 0; i < dots.length; i++) {
              dots[i].classList.toggle("is-active", THEME_ORDER[i] === mode);
            }
          }
        }
      }

      function applyLang(nextPref) {
        var pref = normLang(nextPref);
        if (isUi && pref === "auto") {
          META.langPref = "auto";
          var detected = detectNavigatorLang();
          META.lang = I18N[detected] ? detected : (I18N[META.lang] ? META.lang : "zh");
        } else {
          if (!I18N[pref]) return;
          META.lang = pref;
          META.langPref = isUi ? pref : pref;
        }
        var d = I18N[META.lang] || I18N.zh;
        document.documentElement.lang = META.lang === "zh" ? "zh-CN" : META.lang;
        document.title = d.pageTitle;
        if (langInput) langInput.value = META.lang;
        var brandEl = document.getElementById("js-brand");
        if (brandEl) brandEl.textContent = d.brand;
        var hEl = document.getElementById("js-heading");
        if (hEl) hEl.textContent = d.headingTpl.replace("{client}", META.clientName);
        var descEl = document.getElementById("js-desc");
        if (descEl) {
          descEl.textContent = META.hasSession && d.sessionDescTpl
            ? d.sessionDescTpl.replace("{client}", META.clientName).replace("{server}", META.serverName)
            : (META.usePin ? d.descPinTpl : d.descKeyTpl).replace("{server}", META.serverName);
        }
        var sessBadgeEl = document.getElementById("js-session-badge");
        if (sessBadgeEl && d.sessionBadge) sessBadgeEl.textContent = d.sessionBadge;
        var cliLbl = document.getElementById("js-client-label");
        if (cliLbl && d.clientLabel) cliLbl.textContent = d.clientLabel;
        var redirLbl = document.getElementById("js-redirect-label");
        if (redirLbl && d.redirectLabel) redirLbl.textContent = d.redirectLabel;
        var scopesLbl = document.getElementById("js-scopes-label");
        if (scopesLbl && d.scopesLabel) scopesLbl.textContent = d.scopesLabel;
        var srTitle = document.getElementById("js-scope-read-title");
        if (srTitle && d.scopeReadTitle) srTitle.textContent = d.scopeReadTitle;
        var srDesc = document.getElementById("js-scope-read-desc");
        if (srDesc && d.scopeReadDesc) srDesc.textContent = d.scopeReadDesc;
        var scTitle = document.getElementById("js-scope-control-title");
        if (scTitle && d.scopeControlTitle) scTitle.textContent = d.scopeControlTitle;
        var scDesc = document.getElementById("js-scope-control-desc");
        if (scDesc && d.scopeControlDesc) scDesc.textContent = d.scopeControlDesc;
        var denyBtnEl = document.getElementById("js-deny-btn");
        if (denyBtnEl && d.denyBtn) denyBtnEl.textContent = submitting === "deny" ? (d.denyingBtn || d.denyBtn) : d.denyBtn;
        var sessFooterEl = document.getElementById("js-session-footer");
        if (sessFooterEl && d.sessionFooter) sessFooterEl.textContent = d.sessionFooter;
        var hostLbl = document.getElementById("js-host-label");
        if (hostLbl) hostLbl.textContent = d.targetLabel;
        var devLbl = document.getElementById("js-device-id-label");
        if (devLbl) devLbl.textContent = d.deviceIdLabel;
        var fLbl = document.getElementById("js-field-label");
        if (fLbl) fLbl.textContent = META.usePin ? d.fieldPinLabel : d.fieldKeyLabel;
        if (input) input.placeholder = META.usePin ? d.placeholderPin : d.placeholderKey;
        var pasteTxt = document.getElementById("js-paste-text");
        if (pasteTxt) pasteTxt.textContent = d.pasteBtn;
        if (revealBtn) {
          var eyeLbl = revealed ? d.hideBtn : d.showBtn;
          revealBtn.setAttribute("aria-label", eyeLbl);
          revealBtn.setAttribute("title", eyeLbl);
        }
        if (errBox && !errBox.hidden) {
          if (noticeKind === "session_link") {
            errBox.textContent = d.sessionLinkHint || customErrText || "";
          } else if (META.errorKind === "csrf" && d.errorCsrf) {
            errBox.textContent = customErrText || d.errorCsrf;
          } else {
            errBox.textContent = customErrText || (META.usePin ? d.errorPin : d.errorKey);
          }
        }
        if (submitBtn) {
          var idleTxt = META.hasSession && d.approveBtn ? d.approveBtn : d.submitBtn;
          submitBtn.textContent = submitting === "approve" || submitting === true ? (d.submittingBtn || idleTxt) : idleTxt;
        }
        var s1Pre = document.getElementById("js-step1-pre");
        if (s1Pre) s1Pre.textContent = d.step1Pre;
        var s1Chip = document.getElementById("js-step1-chip");
        if (s1Chip) s1Chip.textContent = d.step1Chip;
        var s2Txt = document.getElementById("js-step2-text");
        if (s2Txt) s2Txt.textContent = d.step2Text;
        var langAutoEl = document.getElementById("js-lang-opt-auto");
        if (langAutoEl && d.langAuto) langAutoEl.textContent = d.langAuto;
        var activeBtnVal = isUi ? META.langPref : META.lang;
        var langSelect = document.getElementById("js-lang-select");
        if (langSelect) {
          langSelect.value = activeBtnVal;
        }
        syncThemeUi();
      }

      var langSelect = document.getElementById("js-lang-select");
      if (langSelect) {
        langSelect.addEventListener("change", function () {
          var val = normLang(this.value) || "auto";
          if (isUi) {
            try { localStorage.setItem("lmcp_ui_lang", val); } catch (_) {}
          }
          applyLang(val);
        });
      }

      if (isUi) {
        var storedLang = "";
        try { storedLang = normLang(localStorage.getItem("lmcp_ui_lang") || ""); } catch (_) {}
        if (!META.hasExplicitLang && storedLang && (storedLang === "auto" || I18N[storedLang])) {
          applyLang(storedLang);
        } else if (!META.hasExplicitLang && META.langPref === "auto") {
          applyLang("auto");
        } else {
          syncThemeUi();
        }
        var themeBtn = document.getElementById("js-theme-btn");
        if (themeBtn) {
          themeBtn.addEventListener("click", function () {
            currentThemeMode = THEME_ORDER[(THEME_ORDER.indexOf(currentThemeMode) + 1) % THEME_ORDER.length];
            try { localStorage.setItem("lmcp_ui_theme", currentThemeMode); } catch (_) {}
            syncThemeUi();
          });
        }
        if (mqDark && mqDark.addEventListener) {
          mqDark.addEventListener("change", function () {
            if (currentThemeMode === "auto") syncThemeUi();
          });
        }
        window.addEventListener("storage", function (ev) {
          if (ev.key === "lmcp_ui_theme") {
            currentThemeMode = readThemeMode();
            syncThemeUi();
          } else if (ev.key === "lmcp_ui_lang") {
            applyLang(normLang(ev.newValue || "") || META.langPref || "auto");
          }
        });
      } else if (!META.hasExplicitLang) {
        var detected = detectNavigatorLang();
        if (detected && detected !== META.lang) applyLang(detected);
      }

      var EYE_ON_SVG = '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>';
      var EYE_OFF_SVG = '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>';
      if (revealBtn && input) {
        revealBtn.addEventListener("click", function () {
          revealed = !revealed;
          input.type = revealed ? "text" : "password";
          var d = I18N[META.lang] || I18N.zh;
          var eyeLbl = revealed ? d.hideBtn : d.showBtn;
          revealBtn.setAttribute("aria-label", eyeLbl);
          revealBtn.setAttribute("title", eyeLbl);
          var eyeIcon = document.getElementById("js-eye-icon");
          if (eyeIcon) eyeIcon.innerHTML = revealed ? EYE_ON_SVG : EYE_OFF_SVG;
          input.focus();
        });
      }

      var pasteBtn = document.getElementById("js-paste-btn");
      function looksLikeSecret(raw) {
        var s = String(raw || "").trim();
        if (!s) return false;
        if (s.indexOf("secret-key=") !== -1 || /(?:^|[?&#])(?:secret_key|key|k)=/i.test(s)) return true;
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
      }
      function showUiInfo(msg, kind) {
        var d = I18N[META.lang] || I18N.zh;
        noticeKind = kind || "info";
        customErrText = msg || (kind === "session_link" ? d.sessionLinkHint || "" : "");
        if (errBox) {
          errBox.classList.add("is-info");
          errBox.setAttribute("role", "status");
          errBox.textContent = customErrText;
          errBox.hidden = !customErrText;
        }
        if (input) input.setAttribute("aria-invalid", "false");
      }

      function handleKeylessSessionLink(targetPath) {
        savePendingRedirect(targetPath);
        if (input) {
          input.value = "";
          input.focus();
        }
        var d = I18N[META.lang] || I18N.zh;
        showUiInfo(d.sessionLinkHint || "", "session_link");
      }

      function readFromClipboard(autoMode) {
        if (!input || !navigator.clipboard || !navigator.clipboard.readText) {
          if (!autoMode && input) input.focus();
          return;
        }
        navigator.clipboard.readText().then(function (txt) {
          var raw = String(txt || "").trim();
          if (!raw) return;
          if (autoMode && !looksLikeSecret(raw)) return;
          if (isUi && !autoMode) {
            var embeddedKey = extractEmbeddedKey(raw);
            var linkPath = extractSessionLinkPath(raw);
            if (!embeddedKey && linkPath) {
              handleKeylessSessionLink(linkPath);
              return;
            }
            if (embeddedKey && linkPath) {
              savePendingRedirect(linkPath);
            }
          }
          var clean = extractKey(raw);
          if (clean) {
            input.value = clean;
            input.focus();
          }
        }).catch(function () {
          if (!autoMode && input) input.focus();
        });
      }
      if (pasteBtn) {
        pasteBtn.addEventListener("click", function () {
          readFromClipboard(false);
        });
      }
      if (input && !input.value && navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: "clipboard-read" }).then(function (st) {
          if (st && st.state === "granted" && !input.value) {
            readFromClipboard(true);
          }
        }).catch(function () {});
      }

      if (input) {
        input.addEventListener("paste", function () {
          setTimeout(function () {
            var rawVal = String(input.value || "").trim();
            if (isUi) {
              var embeddedKey = extractEmbeddedKey(rawVal);
              var linkPath = extractSessionLinkPath(rawVal);
              if (!embeddedKey && linkPath) {
                handleKeylessSessionLink(linkPath);
                return;
              }
              if (embeddedKey && linkPath) {
                savePendingRedirect(linkPath);
              }
            }
            var clean = extractKey(rawVal);
            if (clean && clean !== input.value) input.value = clean;
          }, 0);
        });
      }

      function showUiError(msg) {
        var d = I18N[META.lang] || I18N.zh;
        noticeKind = "error";
        customErrText = msg || "";
        if (errBox) {
          errBox.classList.remove("is-info");
          errBox.setAttribute("role", "alert");
          errBox.textContent = customErrText || d.errorKey;
          errBox.hidden = false;
        }
        if (input) input.setAttribute("aria-invalid", "true");
      }

      function clearUiError() {
        noticeKind = "";
        customErrText = "";
        if (errBox) {
          errBox.classList.remove("is-info");
          errBox.setAttribute("role", "alert");
          errBox.textContent = "";
          errBox.hidden = true;
        }
        if (input) input.setAttribute("aria-invalid", "false");
      }

      function completeUiLoginRedirect() {
        var target = sanitizeRedirectPath(pendingRedirectTarget || readPendingRedirect());
        clearPendingRedirect();
        var currentRel = window.location.pathname + window.location.search;
        if (target && target !== currentRel) {
          window.location.replace(target);
          return;
        }
        window.location.reload();
      }

      function submitUiLogin(cleanKey) {
        if (submitting || !cleanKey) return;
        submitting = true;
        clearUiError();
        var d = I18N[META.lang] || I18N.zh;
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = d.submittingBtn || d.submitBtn;
        }
        fetch("/api/ui/login", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: cleanKey }),
        }).then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            return { ok: res.ok, data: data };
          });
        }).then(function (result) {
          if (result.ok) {
            completeUiLoginRedirect();
            return;
          }
          submitting = false;
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = (I18N[META.lang] || I18N.zh).submitBtn;
          }
          if (result.data && result.data.code === "SESSION_LINK_WITHOUT_KEY") {
            if (result.data.redirectPath) savePendingRedirect(result.data.redirectPath);
            if (input) {
              input.value = "";
              input.focus();
            }
            showUiInfo(result.data.error || ((I18N[META.lang] || I18N.zh).sessionLinkHint || ""), "session_link");
            return;
          }
          showUiError(result.data && result.data.error ? result.data.error : "");
          if (input) input.focus();
        }).catch(function () {
          submitting = false;
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = (I18N[META.lang] || I18N.zh).submitBtn;
          }
          showUiError("");
        });
      }

      function extractAndCleanUrlSecret() {
        try {
          var url = new URL(window.location.href);
          var key = (
            url.searchParams.get("secret-key") ||
            url.searchParams.get("secret_key") ||
            url.searchParams.get("key") ||
            ""
          ).trim();
          var changed = false;
          if (key) {
            url.searchParams.delete("secret-key");
            url.searchParams.delete("secret_key");
            url.searchParams.delete("key");
            changed = true;
          }
          if (!key && url.hash && url.hash.charAt(0) === "#") {
            var hashParams = new URLSearchParams(url.hash.slice(1));
            key = (hashParams.get("k") || hashParams.get("secret-key") || hashParams.get("key") || "").trim();
            if (key) {
              url.hash = "";
              changed = true;
            }
          }
          if (changed && window.history && window.history.replaceState) {
            window.history.replaceState(null, "", url.pathname + url.search);
          }
          return key;
        } catch (_) {
          return "";
        }
      }

      var form = document.getElementById("js-auth-form");
      var denyBtn = document.getElementById("js-deny-btn");
      if (form && META.hasSession && !input) {
        form.addEventListener("submit", function (e) {
          if (submitting) {
            e.preventDefault();
            return;
          }
          var submitter = e.submitter || null;
          var isDenySubmit = Boolean(submitter && submitter.value === "0");
          submitting = isDenySubmit ? "deny" : "approve";
          var d = I18N[META.lang] || I18N.zh;
          setTimeout(function () {
            if (submitBtn) {
              submitBtn.disabled = true;
              if (!isDenySubmit) submitBtn.textContent = d.submittingBtn || d.approveBtn || d.submitBtn;
            }
            if (denyBtn) {
              denyBtn.disabled = true;
              if (isDenySubmit) denyBtn.textContent = d.denyingBtn || d.denyBtn;
            }
          }, 0);
        });
      } else if (form && input) {
        form.addEventListener("submit", function (e) {
          var rawVal = String(input.value || "").trim();
          if (isUi) {
            e.preventDefault();
            var embeddedKey = extractEmbeddedKey(rawVal);
            var linkPath = extractSessionLinkPath(rawVal);
            if (!embeddedKey && linkPath) {
              handleKeylessSessionLink(linkPath);
              return;
            }
            if (embeddedKey && linkPath) {
              savePendingRedirect(linkPath);
            }
            var cleanUi = embeddedKey || extractKey(rawVal);
            if (cleanUi) input.value = cleanUi;
            if (!cleanUi) {
              input.focus();
              return;
            }
            submitUiLogin(cleanUi);
            return;
          }
          var clean = extractKey(rawVal);
          if (clean) input.value = clean;
        });
      }

      if (isUi) {
        if (
          /^\\/remote\\/chat\\/.+/i.test(window.location.pathname) ||
          (/^\\/remote\\/chat\\/?$/i.test(window.location.pathname) && /(?:^|[?&])(?:session|sessionId|session_id)=/i.test(window.location.search || ""))
        ) {
          clearPendingRedirect();
        }
        var urlSecret = extractAndCleanUrlSecret();
        if (urlSecret && input) {
          input.value = urlSecret;
          submitUiLogin(urlSecret);
        }
      }
    })();
  </script>
</body>
</html>`;
}
