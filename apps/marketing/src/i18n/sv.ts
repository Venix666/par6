import type { Messages } from "./en";

export const sv: Messages = {
  layout: {
    defaultTitle: "Par3",
    defaultDescription:
      "Par3 från Parity Labs. Granska planen och låt sedan dina kodagenter leverera.",
    socialImageAlt:
      "Par3: kontrollpanelen för kodagenter, med Claude Code, Codex, OpenCode, Grok Build och Antigravity.",
    homeLabel: "Par3s startsida",
    docs: "Dokumentation",
    webApp: "Webbapp",
    download: "Ladda ned",
    githubLabel: "Par3 på GitHub",
    language: "Språk",
    mitLicensed: "MIT-licensierad",
    basedOn: "Baserad på T3 Code",
    terms: "Villkor",
    privacy: "Integritet",
  },
  home: {
    title: "Par3 | Kontrollpanelen för kodagenter",
    description: "Par3 från Parity Labs. Granska planen och låt sedan dina kodagenter leverera.",
    heroTitle: ["Planera först.", "Låt sedan dina", "agenter leverera."],
    heroSub:
      "Par3 är kontrollpanelen för kodagenter, byggd för team. Granska och godkänn planen innan Claude Code, Codex, GitHub Copilot, Grok Build eller OpenCode rör din kod. Ta med dina egna abonnemang.",
    downloadForMac: "Ladda ned för macOS",
    downloadForWindows: "Ladda ned för Windows",
    downloadForLinux: "Ladda ned för Linux",
    sourceLink: "Visa källkoden",
    screenshotAlt: "Par3 kör subagenter från Claude, Codex, Muse och Gemini i samma tråd",
    plansTitle: "Se planen innan koden",
    plansBody:
      "Planläge är en förstklassig inställning i Par3. Agenten föreslår vad den ska ändra, du granskar och godkänner, och först därefter skriver den kod. För större ändringar låter Spec-läget agenter skriva krav som en människa godkänner innan implementationen börjar. Ditt team har alltid kontroll över vad som landar.",
    plansPoints: [
      "Godkänn, redigera eller avvisa varje plan.",
      "Fungerar med varje agent som stöds.",
      "Din kod stannar på dina maskiner.",
    ],
    harnessTitle: "Ta med eget abonnemang",
    harnessBody:
      "Par3 säljer inte vidare tokens. Anslut Claude Code, Codex, GitHub Copilot, OpenCode, Grok Build, Antigravity eller Pi med de inloggningsuppgifter du redan har. Vi orkestrerar dem, du behåller ditt abonnemang.",
    googleSignIn: "Inloggning med Google",
    harnessPoints: [
      "Inga vidaresålda nycklar. Inga kvottak.",
      "Byt modell mitt i en tråd.",
      "Copilot fungerar med GitHub Enterprise.",
      "Lägg till vilken agent som helst från ACP Registry.",
    ],
    gitVisualLabel:
      "Illustration av Git-flödet i Par3: granska en diff, committa och pusha ändringar och öppna en pull request.",
    prReady: "Klar",
    prCommits: "3 commits",
    viewDiff: "Visa diff",
    openPullRequest: "Öppna pull request",
    commitPush: "Commit & push",
    gitTitle: "En knapp för commit, push och PR.",
    gitBody:
      "Varje agenttråd skriver till en egen gren. När allt ser bra ut öppnar en knapp PR:en med genererad titel, beskrivning och ändringslogg. Granska, kommentera och merga sedan utan att lämna Par3.",
    gitPoints: [
      "Automatiskt genererade PR-titlar och -beskrivningar",
      "Granska diffen direkt innan du pushar",
      "Guidade granskningar och GitHub-stackar",
      "Agenter bevakar sina PR:er för kontroller och granskningar",
      "GitHub, GitHub Enterprise, GitLab, Bitbucket, Azure DevOps och Forgejo",
      "Jira-ärenden visas bredvid grenen",
    ],
    featuresTitle: "Agenter som fortsätter jobba när du går ifrån",
    featuresBody:
      "Kör Par3 på maskinen med din kod och styr den sedan var som helst ifrån. Agenter lämnar över arbete till varandra, vaknar enligt schema och svarar på verktygen ditt team redan använder.",
    features: [
      {
        name: "Arbeta varifrån som helst",
        body: "Nå din maskin från en annan dator, en webbläsare eller din telefon via Parity Connect, Tailscale, ditt lokala nätverk eller SSH. Ingen portvidarebefordran.",
      },
      {
        name: "En riktig mobilapp",
        body: "Följ trådar, svara dina agenter och granska pull requests direkt i iOS och Android.",
      },
      {
        name: "En lead och en sidekick",
        body: "Kombinera en toppmodell med en billigare: leaden planerar och granskar, sidekicken gör jobbet. Inspirerat av Cognitions Devin Fusion. Trådar kan också delegera uppgifter till valfri leverantör i ett eget worktree.",
      },
      {
        name: "Scheman och webhooks",
        body: "Kör en prompt varje morgon eller när GitHub eller en annan tjänst anropar en webhook. Varje körning landar i en tråd som du kan granska.",
      },
      {
        name: "Styr från andra agenter",
        body: "Claude Code, Codex, ChatGPT och andra MCP-klienter loggar in med OAuth för att starta trådar, läsa resultat och hantera arbete.",
      },
      {
        name: "Åtkomst du kan se",
        body: "Välj vilka behörigheter varje enhet eller extern agent får när du parkopplar den, och återkalla åtkomsten när som helst.",
      },
    ],
    openEyebrow: "Öppen källkod",
    openTitle: "Gillar du inte något? Forka det.",
    openPoints: [
      { lead: "Ändra gränssnittet.", rest: "Ge varje yta den stil du vill ha." },
      { lead: "Lägg till en agent.", rest: "Koppla in egna verktyg, modeller och flöden." },
      {
        lead: "Släpp ditt eget bygge.",
        rest: "Hosta det själv eller distribuera det som ditt eget.",
      },
    ],
    forkOnGithub: "Forka på GitHub",
    browseSource: "Visa källkoden",
    ctaTitle: "Dina agenter förtjänar bättre än en terminal.",
    ctaSub:
      "Par3 är gratis, har öppen källkod och är snabbt. Installera det, anslut de agenter du redan betalar för och granska varje plan innan den levereras.",
    otherPlatforms: "Windows · Linux · andra",
  },
  download: {
    title: "Ladda ned | Par3",
    description: "Ladda ned Par3 för macOS, Windows eller Linux.",
    breadcrumb: "Ladda ned",
    heading: "Ladda ned Par3",
    channelLabel: "Releasekanal",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "Har du en Mac med Intel? {link}.",
    intelLink: "Ladda ned x64-bygget",
    linuxNote:
      "Installera .deb-paketet eller kör AppImage-filen direkt för att få uppdateringar i appen. Uppackade kopior kan inte uppdatera sig själva.",
    terminal: "Terminal",
    tryOnce: "Eller testa en gång utan att installera:",
    allBuilds: "Alla byggen finns på {link}",
    releasesPage: "releasesidan på GitHub",
    builtAgo: "Byggd {age}",
    releasesFallback: "Releaser",
  },
};
