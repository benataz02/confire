// DRAFT: owner review (spec §15) — and a native speaker's.
import type { Dict } from "./index.ts";

export const eu: Dict = {
  meta: {
    title: "Confire: AA bidezko eskaintzak SAP Business One duten fabrikatzaileentzat",
    description: "Confirek bezero baten mezua edo PDFa SAP Business Oneko eskaintza konfiguratu eta prezioduna bihurtzen du, minututan. SAP Business One eta Beas duten fabrikatzaileentzat.",
    ogAlt: "Confire: bezeroaren eskaeratik prezioa duen SAP eskaintzara, minututan.",
  },
  skip: "Joan edukira",
  nav: {
    main: "Nagusia", product: "Produktua", security: "Segurtasuna", signIn: "Hasi saioa", demo: "Eskatu demo bat",
    menu: "Menua", language: "Hizkuntza", home: "Confireren hasiera", solutions: "Soluzioak",
  },
  hero: {
    docTitle: "Salmenta-eskaintza",
    docNo: "10482 zk. · SAP Business One",
    title: "Bezeroaren eskaeratik prezioa duen SAP eskaintzara.",
    titleAi: "Minututan.",
    offer: ["Ikusi zure produktu batekin.", "30 minutu.", "Ekarri bezero baten benetako eskaera bat."],
    demo: "Eskatu demo bat",
    see: "Ikusi produktua",
    label: "Nordic Handling AS-rentzako 10482 salmenta-eskaintza: lau garraiagailu, hiru lerro bezeroaren postatik beteak, guztira 41.960,00 EUR, SAP Business Onen sortua.",
    fields: {
      customer: "Bezeroa",
      date: "Data",
      validUntil: "Baliozkoa noiz arte",
      priceList: "Prezio-zerrenda",
    },
    values: {
      customer: "Nordic Handling AS",
      date: "2026 aza. 11",
      validUntil: "2026 aza. 30",
      priceList: "1 · Marjina % 32",
    },
    cols: {
      item: "Artikulua",
      text: "Deskribapena",
      qty: "Kop.",
      price: "Prezioa",
    },
    lines: ["12 m-ko egitura, herdoilgaitza", "5,5 kW-ko eragingailu estandarra", "800 mm-ko banda PV"],
    total: "Guztira",
    filled: "Bezeroaren postatik betea",
    posted: "SAPen sortua",
    mail: {
      label: "Bezeroaren eskaera",
      subject: "Eskaintza: 4 garraiagailu",
      body: "Kaixo, [4 garraiagailu] behar ditugu, [12 m luze|1], [800 mm-ko banda|3] eta [5,5 kW-ko motorra|2] dituztenak. Entrega martxoan.",
    },
  },
  strip: {
    label: "Honekin dabil",
    items: ["SAP Business One", "Beas Manufacturing", "Microsoft 365", "Claude", "ChatGPT"],
    note: "Confire ez dago SAPekin lotuta.",
  },
  problem: {
    title: "Eskaintza batek ez luke arauak ezagutzen dituen ingeniari bakarraren menpe egon behar.",
    pains: [
      {
        title: "Eskaintza ateratzea",
        body: "Postontzi bat, kalkulu-orri bat eta arauak ezagutzen dituen ingeniari bakarra. Gero norbaitek eskuz idazten du SAPen, eta aste bat joan da.",
        attachment: {
          label: "Bezeroaren eskaera",
          subject: "ERANT: ERANT: 4 garraiagailuren eskaintza?",
          body: "Gure eskaintzaren berririk? Aste honetan erabaki behar dugu.",
        },
      },
      {
        title: "Gero inork ez daki non dagoen",
        body: "Bidali ondoren, zure taldeak galdezka ibili behar du eta bezeroak idatzi egiten du galdetzeko. Erantzuna SAPen dago, non begiratu dakienarentzat.",
        attachment: {
          label: "Bezeroa",
          subject: "Eskaeraren egoera?",
          body: "Bidali al da gure eskaera? Bidal diezagukezue albarana?",
        },
      },
    ],
  },
  work: {
    title: "Nola egiten dugun lan zurekin.",
    cards: [
      {
        title: "Demo bat zure produktuarekin",
        body: "30 minutu. Ekarri bezero baten benetako eskaera bat: zure produktu bat modelatu eta zuzenean eskaintzen dugu.",
        link: "Eskatu demo bat",
      },
      {
        title: "Segurtasuna lehenik",
        body: "SAPeko kredentzialak zure zerbitzarian geratzen dira. Agente txiki batek eskaera-zerrenda itxi bat baino ez du birbidaltzen, kanpora, sarrerako atakarik gabe.",
        link: "Nola dabilen konexioa",
      },
      {
        title: "Zurekin martxan jartzen dugu",
        body: "Instalatzaile bat zure SAP zerbitzarian eta lotura-kode bat. Zure lehen modeloa zurekin eraikitzen dugu.",
        link: "Martxan jartzeari buruz",
      },
    ],
  },
  founder: {
    title: "SAP Business One lantegietan ezartzen duen norbaitek egina.",
    lead: "Confire sortu duen pertsonarekin hitz egingo duzu. Atzean dauden arazoak:",
    role: "Salmenta-langilea",
    solved: [
      "SAP Business One Beas Manufacturingekin hasieratik bukaerara ezartzea, lehen tailerretik martxan jarri arte.",
      "Kostu estandarrak benetako ekoizpen-eragiketetatik kalkulatzea.",
      "Ekoizpena kudeatzeko sistema bat lantegi batean martxan jartzea.",
      "Jendeak SAPetik behar zituen txostenak eraikitzea.",
      "ERParen APIen gaineko web-aplikazioak garatzea.",
    ],
  },
  faq: {
    title: "Erosleek galdetzen dutena.",
    lead: "Beste zerbait? Galdetu demoan, zure instalazioa aurrean dugula.",
    items: [
      {
        q: "Confirek lokaleko SAP Business Onerekin funtzionatzen du?",
        a: "Bai, horretarako egina dago. Zure SAP zerbitzariko agente txiki batek Confire Service Layerrarekin konektatzen du, zure suebakian ezer ireki gabe.",
      },
      {
        q: "Beas behar dut?",
        a: "Ez. Beasekin, Confirek zure ibilbideak ere kostatzen ditu. Beas gabe, kostuak materialen zerrendatik eta SAPeko prezio-zerrendetatik ateratzen dira.",
      },
      {
        q: "Zein AA erabiltzen du, eta zer ikusten du?",
        a: "Claude, Anthropicena. Eskaintza bat betetzean, uzten duzun eskaera eta betetzen ari den produktua ikusten ditu. SAPi buruz galdetuta, zuk eskatzen duzuna irakurtzen du, zure baimenekin, eta ez du ezer sortzen zuk onartu gabe.",
      },
      {
        q: "Zer gertatzen da SAP erabilgarri ez badago?",
        a: "Konfiguratzen eta prezioak kalkulatzen jarraitzen duzu, Confirek zure aukera eta prezioez gordetzen duen kopiarekin. SAPen sortzeak itzuli arte itxarongo du.",
      },
      {
        q: "Eskaintza bera bi aldiz sor dezake?",
        a: "Ez. Eskaintza bakoitzak gako bat darama SAPen, ezer sortu aurretik egiaztatzen dena, beraz klik bikoitz batek edo galdutako konexio batek ez du inoiz bigarren bat sortzen.",
      },
      {
        q: "Nire bezeroek erabil dezakete?",
        a: "Bai, beren atariaren bidez, gonbidapenez. Beren eskaintzak, eskaerak, entregak eta fakturak eskatu, onartu eta jarraitzen dituzte, eta ez dituzte besteenak ikusten.",
      },
      {
        q: "SAP Business Oneko txostenak egin ditzaket Crystal Reports eta SQL gabe?",
        a: "Bai. Eskatu txostena Confireren laguntzaileari zure hitzekin. SAPek kalkulatzen ditu zifra guztiak, eta iragazki-barrarekin eta hasierako orrian lauza batekin gordetzen duzu.",
      },
      {
        q: "Claudek edo ChatGPTk nire SAP Business One irakur dezakete?",
        a: "Bai, Confireren MCP zerbitzariaren bidez eta zure baimenekin. Zure datuak irakurri eta batzen ditu; aldatuko lukeen guztia aurretik erakusten zaizu, eta zuk onartzen duzunean bakarrik sortzen da.",
      },
      {
        q: "Zenbat denbora behar da martxan jartzeko?",
        a: "Agentea minututan instalatzen da. Zure lehen produktua modelatzeko da, hain zuzen, demoa.",
      },
    ],
  },
  demo: {
    title: "Ikusi zure produktu batekin.",
    founder: { role: "Sortzailea · Euskal Herria", lead: "Confire sortu duenarekin hitz egingo duzu.", text: "SAP Business One eta Beasen lau ezarpen oso zuzendu ditut Espainiako eta Alemaniako fabrikatzaileetan, eta Beas Manufacturingeko ziurtagiri aurreratua dut." },
    next: [
      { title: "Lanegun batean erantzuten dugu", text: "Zuri ondo datorkizun ordua finkatzeko." },
      { title: "30 minutuko deia", text: "Ekarri bezero baten benetako eskaera bat." },
      { title: "Zure produktu bat modelatzen dugu", text: "Eta eskaintza egiten dugu, zuzenean." },
    ],
    name: "Izena",
    email: "Laneko posta",
    company: "Enpresa",
    setup: "Zure instalazioa",
    setups: ["SAP Business One", "SAP Business One + Beas", "Beste bat"],
    message: "Zer eskaintzen duzu gaur?",
    placeholder: "Garraiatzaileak, mahai altxagarriak, neurrira egindako makinak…",
    required: "derrigorrezkoa",
    privacy: "Erantzuteko bakarrik erabiliko dugu.",
    privacyLink: "Pribatutasuna",
    submit: "Eskatu demo bat",
    sending: "Bidaltzen…",
  },
  solutions: {
    "ai-quoting": {
      name: "IA bidezko konfigurazio automatikoa",
      line: "Posta, PDF edo plano bat konfigurazio bete bihurtzen da.",
      title: "IA bidezko eskaintzak SAP Business Onerako: eskaerak betetzen du konfigurazioa",
      lead: "Utzi bezero baten posta, PDFa edo planoa. Confirek konfigurazioa betetzen du, balio bakoitzaren jatorria adierazten du eta zerbait falta denean galdetzen du.",
    },
    "configurator": {
      name: "Konfiguratzailea eta modelatzailea",
      line: "Zure arauak, materialen zerrenda eta ibilbideak, SAPeko prezioekin.",
      title: "SAP Business Onerako produktu-konfiguratzailea, zure datuetatik ateratako prezioekin",
      lead: "Modelatu zure produktuak behin: arauak, materialen zerrenda, Beaseko ibilbideak eta SAPeko prezio-zerrendak. Konfigurazio bakoitza egiaztatu eta kopuruka kostatzen da, eta SAP erabilgarri ez dagoenean ere eskaintzak egiten jarrai dezakezu.",
    },
    "sap-quotations": {
      name: "Eskaintzak SAPen",
      line: "Behin bakarrik sortuak, eskaerara kopiatuak, zure Microsoft 365etik bidaliak.",
      title: "Salmenta-eskaintzak SAP Business Onen, behin bakarrik sortuak",
      lead: "Eskaintza SAPera eskuz idatzi izan bazenu bezala iristen da: behin bakarrik, aukerak eskaintza bakarrean, eskaerara kopiatua, SAPen formatuarekin inprimatua eta zure Microsoft 365 postontzitik bidalia.",
    },
    "customer-portal": {
      name: "Bezeroen ataria",
      line: "Bezeroek beren dokumentuak eskatu, onartu eta jarraitzen dituzte.",
      title: "Bezeroen ataria SAP Business Onerako",
      lead: "Gonbidatu zure bezeroak. Produktu konfiguratu bat eskatzen dute, zure eskaintza onartzen dute eta beren eskaerak, entregak eta fakturak ikusten dituzte, eta beste inorenak ez.",
    },
    "project-tracking": {
      name: "Proiektuen jarraipena",
      line: "Eskaeratik fakturara denbora-lerro bakarrean, zuretzat eta bezeroarentzat.",
      title: "Proiektuen jarraipena eskaeratik fakturara",
      lead: "Eskaera bakoitzak denbora-lerro bat du: eskaintza, eskaera, entrega eta faktura SAPek erregistratzen dituen bezala, iruzkin eta fitxategiekin. Zure taldeak eta zure bezeroak istorio bera ikusten dute.",
    },
    "reports": {
      name: "Txostenak",
      line: "Eskatu hitzez; SAPek kalkulatzen ditu zifra guztiak.",
      title: "SAP Business Oneko txostenak, hitzez eskatuak",
      lead: "Eskatu Confireren laguntzaileari behar duzun txostena. SAPek kalkulatzen ditu zifra guztiak; txosten gorde bat jasotzen duzu, iragazki-barrarekin eta zure hasierako orrian lauza batekin. Crystal Reports eta SQL gabe.",
    },
    "ask-your-sap": {
      name: "Galdetu zure SAPi",
      line: "Laguntzailea, edo Claude eta ChatGPT MCP bidez.",
      title: "Galdetu SAP Business Oneri zure hitzekin: laguntzailea eta MCP zerbitzari bat",
      lead: "Galdetu Confireren laguntzaileari, edo zure Claude edo ChatGPTri Confireren MCP zerbitzariaren bidez. Zure SAPeko datuak irakurri eta batzen ditu, eta aldatuko lukeen guztia zure onarpenaren zain geratzen da.",
    },
    "security": {
      name: "Segurtasuna eta SAP konexioa",
      line: "Kredentzialak zure zerbitzarian geratzen dira. Sarrerako atakarik ez.",
      title: "SAP Business One modu seguruan konektatzea: kredentzialak ez dira inoiz zure zerbitzaritik ateratzen",
      lead: "Zure SAP zerbitzariko agente txiki batek gordetzen du saioa, eta eskaera-zerrenda itxi bat baino ez du birbidaltzen, kanpora eta tunel zifratu batetik. Ez da ezer irekitzen zure suebakian.",
    },
  },
  footer: {
    about: "AA bidezko eskaintzak SAP Business One duten fabrikatzaileentzat.",
    product: "Produktua",
    company: "Enpresa",
    contact: "Harremana",
    legal: "Legezkoa",
    languages: "Hizkuntzak",
    trademark: "SAP eta SAP Business One SAP SEren markak dira. Confire ez dago SAPekin lotuta.",
    illustrative: "Produktuaren irudietako zifrak adierazgarriak dira.",
  },
  legal: { privacy: "Pribatutasuna", "legal-notice": "Lege-oharra", cookies: "Cookieak" },
  consent: {
    title: "Cookieak",
    text: "LinkedIn eta Metako zein iragarkik ekartzen zaituzten neurtu nahi genuke. Horretarako enpresa horien cookieak erabiltzen dira.",
    details: "Xehetasunak",
    reject: "Baztertu",
    accept: "Onartu",
    settings: "Cookieen ezarpenak",
  },
  thanks: {
    title: "Eskerrik asko",
    description: "Zure demo-eskaera Confirera iritsi da.",
    heading: "Eskerrik asko. Laster idatziko dizugu.",
    text: "Zure eskaera iritsi zaigu. Lanegun batean erantzuten dugu demoaren ordua finkatzeko.",
    back: "Itzuli hasierara",
  },
  demoError: {
    title: "Eskaera ez da bidali",
    description: "Zure demo-eskaera ezin izan da bidali.",
    heading: "Zerbait gaizki joan da.",
    text: "Zure eskaera ez zaigu iritsi.",
    writeTo: "Idatzi iezaguzu helbide honetara:",
    tryLater: "Saiatu berriro pixka bat barru.",
    retry: "Itzuli formulariora",
  },
  notFound: {
    title: "Ez da orria aurkitu",
    description: "Orri hau ez dago.",
    heading: "Orri hau ez dago.",
    text: "Baliteke esteka zaharra izatea edo helbidea gaizki idatzita egotea.",
    back: "Joan hasierara",
  },
};
