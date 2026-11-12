// The site's English copy, and the shape every language must match (index.ts `Dict`): a missing or
// extra key in es.ts/eu.ts is a type error. Draft copy (spec 2026-10-30 §6); every figure in the
// visuals is illustrative and checked before launch (§15). `[…]` marks a highlighted fragment.

export const en = {
  meta: {
    title: "Confire: AI quoting for SAP Business One manufacturers",
    description: "Confire turns a customer's email or PDF into a configured, priced SAP Business One quotation in minutes. Built for manufacturers on SAP Business One and Beas.",
    ogAlt: "Confire: from a customer's request to a priced SAP quotation, in minutes.",
  },
  skip: "Skip to content",
  nav: {
    main: "Main", product: "Product", security: "Security", signIn: "Sign in", demo: "Book a demo",
    menu: "Menu", language: "Language", home: "Confire home", solutions: "Solutions",
  },
  hero: {
    docTitle: "Sales Quotation",
    docNo: "No. 10482 · SAP Business One",
    title: "From a customer's request to a priced SAP quotation.",
    titleAi: "In minutes.",
    offer: ["See it on one of your own products.", "30 minutes.", "Bring a real customer request."],
    demo: "Book a demo",
    see: "See the product",
    label: "Sales quotation 10482 for Nordic Handling AS: four conveyors, three lines filled from the customer's email, total EUR 41,960.00, posted to SAP Business One.",
    fields: {
      customer: "Customer",
      date: "Date",
      validUntil: "Valid until",
      priceList: "Price list",
    },
    values: {
      customer: "Nordic Handling AS",
      date: "11 Nov 2026",
      validUntil: "30 Nov 2026",
      priceList: "1 · Margin 32%",
    },
    cols: {
      item: "Item",
      text: "Description",
      qty: "Qty",
      price: "Price",
    },
    lines: ["Frame 12 m, stainless", "Standard drive 5.5 kW", "Belt 800 mm PV"],
    total: "Total",
    filled: "Filled from the customer's email",
    posted: "Posted to SAP",
    mail: {
      label: "Customer request",
      subject: "Quote: 4 conveyors",
      body: "Hi, we need [4 conveyors], [12 m long|1] with an [800 mm belt|3] and a [5.5 kW motor|2]. Delivery in March.",
    },
  },
  strip: {
    label: "Works with",
    items: ["SAP Business One", "Beas Manufacturing", "Microsoft 365", "Claude", "ChatGPT"],
    note: "Confire is not affiliated with SAP.",
  },
  problem: {
    title: "A quotation shouldn't need the one engineer who knows the rules.",
    pains: [
      {
        title: "Getting the quotation out",
        body: "An inbox, a spreadsheet and the one engineer who knows the rules. Then someone types it into SAP by hand, and a week has gone.",
        attachment: {
          label: "Customer request",
          subject: "Re: Re: Quote for 4 conveyors?",
          body: "Any news on our quote? We need to decide this week.",
        },
      },
      {
        title: "Then nobody sees where it stands",
        body: "Once it is sent, your team asks around and your customer writes to ask. The answer is in SAP, for whoever knows where to look.",
        attachment: {
          label: "Customer",
          subject: "Order status?",
          body: "Has our order shipped? Could you send the delivery note?",
        },
      },
    ],
  },
  work: {
    title: "How we work with you.",
    cards: [
      {
        title: "A demo on your product",
        body: "30 minutes. Bring a real customer request: we model one of your products and quote it live.",
        link: "Book a demo",
      },
      {
        title: "Security first",
        body: "SAP credentials stay on your server. A small agent forwards only an allowlist of requests, outbound, with no inbound ports.",
        link: "How the connection works",
      },
      {
        title: "Set up with you",
        body: "One installer on your SAP server and a pairing code. We build your first model with you.",
        link: "Read about setup",
      },
    ],
  },
  founder: {
    title: "Built by someone who implements SAP Business One in plants.",
    lead: "You will talk to the person who built Confire. The problems behind it:",
    role: "Sales employee",
    solved: [
      "Implemented SAP Business One with Beas Manufacturing end to end, from the first workshop to go-live.",
      "Worked out standard costs from real production operations.",
      "Put a production-management system into a plant.",
      "Built the reports people needed out of SAP.",
      "Wrote web applications over the ERP's APIs.",
    ],
  },
  faq: {
    title: "Questions buyers ask.",
    lead: "Something else? Ask it in the demo, with your own setup in front of us.",
    items: [
      {
        q: "Does Confire work with on-premise SAP Business One?",
        a: "Yes, that's what it's built for. A small agent on your SAP server connects Confire to the Service Layer, with nothing to open in your firewall.",
      },
      {
        q: "Do I need Beas?",
        a: "No. With Beas, Confire also costs your routings. Without it, costs come from the BOM and your SAP price lists.",
      },
      {
        q: "Which AI does it use, and what does it see?",
        a: "Claude, by Anthropic. Filling a quotation, it sees the request you drop and the product it is filling. Asked about SAP, it reads what you ask for, with your permissions, and posts nothing without your accept.",
      },
      {
        q: "What happens if SAP is offline?",
        a: "You keep configuring and pricing from Confire's copy of your options and prices. Posting to SAP waits until it's back.",
      },
      {
        q: "Can it post the same quotation twice?",
        a: "No. Each quotation carries a key in SAP that is checked before anything is created, so a double click or a lost connection never makes a second one.",
      },
      {
        q: "Can my customers use it?",
        a: "Yes, through their own portal, by invitation. They request, approve and follow their own quotations, orders, deliveries and invoices, and see nobody else's.",
      },
      {
        q: "Can I build SAP Business One reports without Crystal Reports or SQL?",
        a: "Yes. Ask Confire's assistant for the report in words. SAP computes every figure, and you save it with a filter bar and a tile on your home page.",
      },
      {
        q: "Can Claude or ChatGPT read my SAP Business One?",
        a: "Yes, through Confire's MCP server, with your own permissions. It reads and totals your data; anything it would change is shown to you first and posted only when you accept.",
      },
      {
        q: "How long does setup take?",
        a: "The agent installs in minutes. Modelling your first product is what the demo is for.",
      },
    ],
  },
  demo: {
    title: "See it on one of your own products.",
    founder: { role: "Founder · Basque Country", lead: "You'll talk to the person who built Confire.", text: "I've led four end-to-end SAP Business One and Beas implementations for manufacturers in Spain and Germany, and I'm Advanced Certified in Beas Manufacturing." },
    next: [
      { title: "We reply within one working day", text: "To set a time that suits you." },
      { title: "A 30-minute call", text: "Bring a real customer request." },
      { title: "We model one of your products", text: "And quote it, live." },
    ],
    name: "Name",
    email: "Work email",
    company: "Company",
    setup: "Your setup",
    setups: ["SAP Business One", "SAP Business One + Beas", "Something else"],
    message: "What do you quote today?",
    placeholder: "Conveyors, lift tables, custom machinery…",
    required: "required",
    privacy: "We'll only use this to reply.",
    privacyLink: "Privacy",
    submit: "Request a demo",
    sending: "Sending…",
  },
  solutions: {
    "ai-quoting": {
      name: "AI auto-configuration",
      line: "An email, PDF or drawing becomes a filled configuration.",
      title: "AI quoting for SAP Business One: the request fills the configuration",
      lead: "Drop a customer's email, PDF or drawing. Confire fills the configuration, puts a source on every value and asks when something is missing.",
    },
    "configurator": {
      name: "Configurator and model builder",
      line: "Your rules, BOM and routing, priced from SAP.",
      title: "A product configurator for SAP Business One, priced from your own data",
      lead: "Model your products once: rules, BOM, Beas routing and SAP price lists. Every configuration is checked and costed per quantity, and quoting goes on while SAP is offline.",
    },
    "sap-quotations": {
      name: "Quotations in SAP",
      line: "Posted once, copied to order, mailed from your Microsoft 365.",
      title: "SAP Business One quotations, posted exactly once",
      lead: "The quotation lands in SAP as if typed by hand: once, alternatives as one offer, copied to order, printed in SAP's own layout and mailed from your Microsoft 365 mailbox.",
    },
    "customer-portal": {
      name: "Customer portal",
      line: "Customers request, approve and follow their own documents.",
      title: "A customer portal for SAP Business One",
      lead: "Invite your customers. They request a configured product, approve your quotation and see their own orders, deliveries and invoices, and nobody else's.",
    },
    "project-tracking": {
      name: "Project follow-up",
      line: "Request to invoice on one timeline, for you and the customer.",
      title: "Project follow-up from request to invoice",
      lead: "Every request keeps one timeline: the quotation, the order, the delivery and the invoice as SAP records them, with comments and files. Your team and your customer see the same story.",
    },
    "reports": {
      name: "Reports",
      line: "Ask in words; SAP computes every figure.",
      title: "SAP Business One reports, asked for in words",
      lead: "Ask Confire's assistant for the report you need. SAP computes every figure; you get a saved report with a filter bar and a tile on your home page. No Crystal Reports, no SQL.",
    },
    "ask-your-sap": {
      name: "Ask your SAP",
      line: "The assistant, or Claude and ChatGPT over MCP.",
      title: "Ask SAP Business One in plain words: the assistant and an MCP server",
      lead: "Ask Confire's assistant, or your own Claude or ChatGPT through Confire's MCP server. It reads and totals your SAP data, and anything it would change waits for your accept.",
    },
    "security": {
      name: "Security and SAP connection",
      line: "Credentials stay on your server. No inbound ports.",
      title: "Connecting SAP Business One securely: credentials never leave your server",
      lead: "A small agent on your SAP server holds the login and forwards only an allowlist of requests, outbound through an encrypted tunnel. Nothing opens in your firewall.",
    },
  },
  footer: {
    about: "AI quoting for manufacturers on SAP Business One.",
    product: "Product",
    company: "Company",
    contact: "Contact",
    legal: "Legal",
    languages: "Languages",
    trademark: "SAP and SAP Business One are trademarks of SAP SE. Confire is not affiliated with SAP.",
    illustrative: "Figures in product visuals are illustrative.",
  },
  legal: { privacy: "Privacy", "legal-notice": "Legal notice", cookies: "Cookies" },
  consent: {
    title: "Cookies",
    text: "We'd like to measure which LinkedIn and Meta ads bring you here. That uses those companies' cookies.",
    details: "Details",
    reject: "Reject",
    accept: "Accept",
    settings: "Cookie settings",
  },
  thanks: {
    title: "Thank you",
    description: "Your demo request reached Confire.",
    heading: "Thanks. We'll be in touch.",
    text: "Your request reached us. We reply within one working day to set a time for the demo.",
    back: "Back to the home page",
  },
  demoError: {
    title: "Request not sent",
    description: "Your demo request could not be sent.",
    heading: "Something went wrong.",
    text: "Your request didn't reach us.",
    writeTo: "Write to us at",
    tryLater: "Please try again in a little while.",
    retry: "Back to the form",
  },
  notFound: {
    title: "Page not found",
    description: "This page doesn't exist.",
    heading: "This page doesn't exist.",
    text: "The link may be old, or the address mistyped.",
    back: "Go to the home page",
  },
};
