// Polish. Same shape as `en` (see `Messages`). `{name}` placeholders survive translation.
import type { Messages } from "./en";

export const pl: Messages = {
  layout: {
    defaultTitle: "Par3",
    defaultDescription:
      "Par3 od Parity Labs. Najpierw przejrzyj plan, a potem pozwól agentom kodującym dowieźć zmiany.",
    socialImageAlt:
      "Par3: płaszczyzna sterowania dla agentów kodujących, z Claude Code, Codex, OpenCode, Grok Build i Antigravity.",
    homeLabel: "Strona główna Par3",
    docs: "Dokumentacja",
    webApp: "Wersja webowa",
    download: "Pobierz",
    githubLabel: "Par3 na GitHubie",
    language: "Język",
    mitLicensed: "Licencja MIT",
    basedOn: "Oparte na T3 Code",
    terms: "Warunki",
    privacy: "Prywatność",
  },
  home: {
    title: "Par3 | Płaszczyzna sterowania dla agentów kodujących",
    description:
      "Par3 od Parity Labs. Najpierw przejrzyj plan, a potem pozwól agentom kodującym dowieźć zmiany.",
    heroTitle: ["Najpierw plan.", "Potem pozwól", "agentom działać."],
    heroSub:
      "Par3 to płaszczyzna sterowania dla agentów kodujących stworzona dla zespołów. Przejrzyj i zatwierdź plan, zanim Claude Code, Codex, GitHub Copilot, Grok Build lub OpenCode dotkną Twojego kodu. Używaj własnych subskrypcji.",
    downloadForMac: "Pobierz na macOS",
    downloadForWindows: "Pobierz na Windows",
    downloadForLinux: "Pobierz na Linuksa",
    sourceLink: "Zobacz kod źródłowy",
    screenshotAlt: "Par3 uruchamiający subagenty Claude, Codex, Muse i Gemini w jednym wątku",
    plansTitle: "Zobacz plan przed kodem",
    plansBody:
      "Tryb planu to podstawowe ustawienie w Par3. Agent proponuje, co zmieni, Ty to przeglądasz i zatwierdzasz, a dopiero potem pisze kod. Przy większych zmianach tryb specyfikacji każe agentom spisać wymagania zatwierdzane przez człowieka przed startem implementacji. Twój zespół zachowuje pełną kontrolę nad tym, co trafia do repozytorium.",
    plansPoints: [
      "Zatwierdzaj, edytuj lub odrzucaj każdy plan.",
      "Działa z każdym obsługiwanym agentem.",
      "Twój kod zostaje na Twoich maszynach.",
    ],
    harnessTitle: "Przynieś własną subskrypcję",
    harnessBody:
      "Par3 nie odsprzedaje tokenów. Podłącz Claude Code, Codex, GitHub Copilot, OpenCode, Grok Build, Antigravity lub Pi z danymi uwierzytelniającymi, które już masz. My nimi orkiestrujemy, a Ty zachowujesz swój plan.",
    googleSignIn: "Logowanie Google",
    harnessPoints: [
      "Bez odsprzedaży kluczy. Bez limitów.",
      "Zmieniaj modele w trakcie wątku.",
      "Copilot działa z GitHub Enterprise.",
      "Dodaj dowolnego agenta z ACP Registry.",
    ],
    gitVisualLabel:
      "Ilustracja przepływu Git w Par3: przegląd diffa, commit i push zmian oraz otwarcie pull requesta.",
    prReady: "Gotowy",
    prCommits: "3 commity",
    viewDiff: "Zobacz diff",
    openPullRequest: "Otwórz pull request",
    commitPush: "Commit i push",
    gitTitle: "Jeden przycisk: commit, push i PR.",
    gitBody:
      "Każdy wątek agenta pisze na własnej gałęzi. Gdy wszystko wygląda dobrze, jeden przycisk otwiera PR z wygenerowanym tytułem, opisem i listą zmian. Potem przeglądasz, komentujesz i mergujesz bez wychodzenia z Par3.",
    gitPoints: [
      "Automatycznie generowane tytuły i opisy PR",
      "Przegląd diffa przed pushem",
      "Przewodniki po code review i stosy GitHub",
      "Agenci obserwują swoje PR pod kątem checków i recenzji",
      "GitHub, GitHub Enterprise, GitLab, Bitbucket, Azure DevOps i Forgejo",
      "Zgłoszenia Jira widoczne obok gałęzi",
    ],
    featuresTitle: "Agenci, którzy pracują dalej, gdy odejdziesz od biurka",
    featuresBody:
      "Uruchom Par3 na maszynie z Twoim kodem i steruj nim z dowolnego miejsca. Agenci przekazują sobie zadania, budzą się według harmonogramu i integrują z narzędziami, których Twój zespół już używa.",
    features: [
      {
        name: "Pracuj z dowolnego miejsca",
        body: "Łącz się ze swoją maszyną z innego komputera, przeglądarki lub telefonu przez Parity Connect, Tailscale, sieć lokalną albo SSH. Bez przekierowania portów.",
      },
      {
        name: "Prawdziwa aplikacja mobilna",
        body: "Śledź wątki, odpowiadaj agentom i przeglądaj pull requesty natywnie na iOS i Androidzie.",
      },
      {
        name: "Prowadzący i pomocnik",
        body: "Połącz czołowy model z tańszym: prowadzący planuje i recenzuje, a pomocnik wykonuje pracę. Zainspirowane Devin Fusion od Cognition. Wątki mogą też delegować zadania dowolnemu dostawcy w osobnym worktree.",
      },
      {
        name: "Harmonogramy i webhooki",
        body: "Uruchamiaj prompt każdego ranka albo zawsze, gdy GitHub lub inna usługa wywoła webhook. Każde uruchomienie trafia do wątku, który możesz przejrzeć.",
      },
      {
        name: "Steruj z innych agentów",
        body: "Claude Code, Codex, ChatGPT i inni klienci MCP logują się przez OAuth, aby uruchamiać wątki, odczytywać wyniki i zarządzać zadaniami.",
      },
      {
        name: "Widoczny dostęp",
        body: "Wybieraj uprawnienia dla każdego urządzenia lub zewnętrznego agenta podczas parowania i cofaj dostęp w dowolnym momencie.",
      },
    ],
    openEyebrow: "Open source",
    openTitle: "Nie podoba Ci się coś? Sforkuj to.",
    openPoints: [
      { lead: "Zmień interfejs.", rest: "Przystosuj każdy ekran do własnego gustu." },
      { lead: "Dodaj agenta.", rest: "Podłącz własne narzędzia, modele i przepływy." },
      {
        lead: "Wydaj własną wersję.",
        rest: "Hostuj samodzielnie albo dystrybuuj jako swój produkt.",
      },
    ],
    forkOnGithub: "Forkuj na GitHubie",
    browseSource: "Przeglądaj kod źródłowy",
    ctaTitle: "Twoi agenci zasługują na coś lepszego niż terminal.",
    ctaSub:
      "Par3 jest darmowy, open source i szybki. Zainstaluj go, podłącz agentów, za których już płacisz, i przejrzyj każdy plan przed wdrożeniem.",
    otherPlatforms: "Windows · Linux · inne",
  },
  download: {
    title: "Pobierz | Par3",
    description: "Pobierz Par3 na macOS, Windows lub Linux.",
    breadcrumb: "Pobierz",
    heading: "Pobierz Par3",
    channelLabel: "Kanał wydań",
    stable: "Stabilna",
    nightly: "Nightly",
    intelNote: "Masz Maca z Intelem? {link}.",
    intelLink: "Pobierz wersję x64",
    linuxNote:
      "Aby korzystać z aktualizacji w aplikacji, zainstaluj pakiet .deb lub uruchom plik AppImage bezpośrednio. Rozpakowane kopie nie mogą się same aktualizować.",
    terminal: "Terminal",
    tryOnce: "Albo wypróbuj bez instalacji:",
    allBuilds: "Wszystkie wersje znajdziesz na: {link}",
    releasesPage: "stronie wydań na GitHubie",
    builtAgo: "Zbudowano {age}",
    releasesFallback: "Wydania",
  },
};
