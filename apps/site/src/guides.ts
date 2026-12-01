import type { Lang } from "./i18n/index.ts";
import type { ViewName } from "./solutions.ts";

// Search-intent pages (owner 2026-12-01: "Home + SEO pages", English and Spanish at once). Each
// answers its query in the first paragraph, shows the product, compares honestly with no figures,
// and closes on the demo. Every claim is one PRODUCT.md backs; nothing measured, nobody quoted.

export const GUIDES = ["sap-business-one-cpq", "beas-quoting", "ai-for-sap-business-one"] as const;
export type GuideSlug = (typeof GUIDES)[number];
export const GUIDE_LANGS = ["en", "es"] as const satisfies readonly Lang[];
export type GuideLang = (typeof GUIDE_LANGS)[number];
export const guidePath = (g: GuideSlug) => `/${g}/`;
/** The last real edit: shown on the page and as dateModified. */
export const GUIDE_UPDATED = "2026-12-01";

export const GUIDE_VIEWS: Record<GuideSlug, [ViewName, ViewName]> = {
  "sap-business-one-cpq": ["config", "quote"],
  "beas-quoting": ["price", "timeline"],
  "ai-for-sap-business-one": ["chat", "report"],
};

interface Guide {
  /** the menu's label */ name: string;
  title: string; description: string;
  h1: string; answer: string;
  stepsTitle: string; steps: { title: string; body: string }[];
  compareTitle: string; compareCols: [string, string, string]; compare: [string, string, string][];
  needsTitle: string; needs: string[];
  faq: { q: string; a: string }[];
}
interface GuideChrome { updated: string; by: string; related: string; faq: string; cta: string; ctaLead: string }

export const GUIDE_CHROME: Record<GuideLang, GuideChrome> = {
  en: { updated: "Updated", by: "Written by", related: "Read next", faq: "Questions", cta: "See it on one of your products", ctaLead: "A 30-minute demo: we model one of your products and quote it live." },
  es: { updated: "Actualizado", by: "Escrito por", related: "Siga leyendo", faq: "Preguntas", cta: "Véalo con uno de sus productos", ctaLead: "Una demo de 30 minutos: modelamos uno de sus productos y lo ofertamos en directo." },
};

export const GUIDE_TEXT: Record<GuideLang, Record<GuideSlug, Guide>> = {
  en: {
    "sap-business-one-cpq": {
      name: "CPQ for SAP Business One",
      title: "CPQ for SAP Business One: configure, price and quote from your own SAP data",
      description: "Confire is a CPQ for manufacturers on on-premise SAP Business One: it reads the customer's request, configures by your rules, prices from your BOM, routing and price lists, and posts the quotation once.",
      h1: "CPQ for SAP Business One, built for manufacturers",
      answer: "Confire is a configure-price-quote (CPQ) tool for manufacturers who run SAP Business One on their own server. It reads a customer's request (an email, a PDF or a drawing), configures the product against your rules, prices it from your BOM, Beas routing and SAP price lists, and posts the sales quotation to SAP Business One exactly once. Your SAP credentials never leave your server.",
      stepsTitle: "How quoting works with Confire",
      steps: [
        { title: "Read the request", body: "Drop the customer's email, PDF or drawing. The AI fills the configuration and puts a source on every value; when something is missing, it asks instead of guessing." },
        { title: "Configure by your rules", body: "Your parameters, rules, BOM and routing live in one model. An option that breaks a rule is ruled out before anyone can pick it." },
        { title: "Price from SAP", body: "Cost and price come per quantity from your BOM, Beas routing and SAP price lists. A missing price is flagged, never hidden." },
        { title: "Post to SAP once", body: "The quotation lands in SAP Business One with its lines and alternatives. A key checked before every post means a retry never makes a second one." },
      ],
      compareTitle: "Quoting today, and with Confire",
      compareCols: ["", "Spreadsheet and retyping", "Confire"],
      compare: [
        ["The request", "Read and retyped by hand", "Filled by AI, a source on every value"],
        ["The rules", "In one engineer's head", "In a model that checks every option"],
        ["The price", "A copy of last year's prices", "Your BOM, routing and SAP price lists, per quantity"],
        ["Into SAP", "Typed again", "Posted once, alternatives included"],
        ["Afterwards", "Asking around for the status", "One timeline from request to invoice"],
      ],
      needsTitle: "What you need",
      needs: ["SAP Business One on your own server, with its Service Layer.", "Confire's agent on your SAP server (Windows): one installer and a pairing code, no inbound ports.", "Beas Manufacturing if you want routing costs; without it, costs come from the BOM and price lists.", "Microsoft 365, optionally, to mail quotations from your own mailbox."],
      faq: [
        { q: "What is CPQ?", a: "Configure, price, quote: software that turns a product's options into a valid configuration, prices it and produces the quotation. Confire does it against SAP Business One's own data and posts the quotation there." },
        { q: "Does Confire replace SAP Business One?", a: "No. SAP Business One stays your ERP. Confire reads its items, BOMs and price lists, and writes the quotations and orders it makes into it." },
        { q: "Does it work with on-premise SAP Business One?", a: "Yes, that's what it's built for. A small agent on your SAP server connects Confire to the Service Layer, with nothing to open in your firewall." },
        { q: "Can it post the same quotation twice?", a: "No. Each quotation carries a key in SAP that is checked before anything is created, so a double click or a lost connection never makes a second one." },
        { q: "How long does it take to start?", a: "The agent installs in minutes. Modelling your first product is what the 30-minute demo is for." },
      ],
    },
    "beas-quoting": {
      name: "Quoting with Beas",
      title: "Quoting with Beas Manufacturing: routing costs in every SAP Business One quotation",
      description: "Confire prices configured products from their BOM and Beas routing, per quantity, and posts the quotation to SAP Business One. Built by someone who implements SAP Business One with Beas.",
      h1: "Quotations with Beas routing costs, priced in minutes",
      answer: "With Beas Manufacturing on SAP Business One, a configured product's real cost includes its routing, not only its materials. Confire models your product once, with its parameters, rules, BOM and Beas routing, and prices every configuration per quantity from those operations and your SAP price lists. The quotation is posted to SAP Business One, and the request follows the order into production in Beas.",
      stepsTitle: "From a Beas routing to a quotation",
      steps: [
        { title: "Model the product once", body: "Parameters, rules, BOM and Beas routing in one model your engineers own, checked on every save." },
        { title: "Configure the request", body: "The customer's email fills the configuration; your rules rule out what can't be built." },
        { title: "Cost per quantity", body: "Materials from the BOM, operations from the Beas routing, prices from your SAP price lists: shown at every quantity you quote." },
        { title: "Post, then follow it", body: "The quotation is posted to SAP once. When it is ordered and goes into production in Beas, the request shows it." },
      ],
      compareTitle: "Costing a configured product",
      compareCols: ["", "By hand", "Confire"],
      compare: [
        ["Materials", "Looked up item by item", "From the BOM of the configuration"],
        ["Operations", "Estimated from experience", "From the Beas routing"],
        ["Quantities", "One price, adjusted by feel", "Cost and price at every quantity"],
        ["Into SAP", "Typed again", "Posted once"],
      ],
      needsTitle: "What you need",
      needs: ["SAP Business One on your own server with Beas Manufacturing.", "Your products' BOMs and routings, or the rules to derive them: we build the first model with you.", "Confire's agent on your SAP server (Windows), with no inbound ports."],
      faq: [
        { q: "Do I need Beas to use Confire?", a: "No. With Beas, Confire also costs your routings. Without it, costs come from the BOM and your SAP price lists." },
        { q: "Does Confire create Beas work orders?", a: "No. Confire posts quotations and orders in SAP Business One; production stays in Beas, and Confire shows when it starts." },
        { q: "Can sales quote without the engineer?", a: "Yes. The engineer's rules live in the model, so every configuration sales builds is one the plant can make." },
        { q: "Who builds the model?", a: "Your engineers or admins, in Confire's model builder. In the demo we build your first one with you." },
      ],
    },
    "ai-for-sap-business-one": {
      name: "AI for SAP Business One",
      title: "AI for SAP Business One: ask your ERP in plain words, with Confire, Claude or ChatGPT",
      description: "Ask SAP Business One in plain words, in Confire's assistant or from your own Claude or ChatGPT over MCP. SAP computes every figure; nothing is posted without your accept.",
      h1: "AI for SAP Business One: ask your ERP in plain words",
      answer: "Confire connects AI to on-premise SAP Business One in two ways: its own assistant, and an MCP server that lets your own Claude or ChatGPT read and total your SAP data with your permissions. SAP computes every figure, and anything the AI would change is shown to you first and posted only when you accept. Over MCP, an AI reads, totals and proposes; saved reports are built in Confire's own assistant.",
      stepsTitle: "How it works",
      steps: [
        { title: "Connect SAP once", body: "A small agent on your SAP server holds the login and forwards only an allowlist of requests, outbound, with no inbound ports." },
        { title: "Ask in plain words", body: "In Confire's assistant, or from Claude or ChatGPT through Confire's MCP server, each person with their own SAP permissions." },
        { title: "SAP computes the figures", body: "Totals and counts are computed by SAP itself, never added up by the AI." },
        { title: "You accept every change", body: "A change is shown before and after, and posted only when you click Post. An AI that cannot ask posts nothing." },
      ],
      compareTitle: "Getting answers out of SAP",
      compareCols: ["", "Today", "With Confire"],
      compare: [
        ["A new report", "Crystal Reports or SQL, by whoever knows them", "Asked for in words, saved with a filter bar"],
        ["A quick figure", "Export, then a spreadsheet", "Asked, and computed by SAP"],
        ["A change in SAP", "Opened and edited by hand", "Proposed, then posted when you accept"],
        ["Your own AI", "No access to the ERP", "Claude or ChatGPT over MCP, with your permissions"],
      ],
      needsTitle: "What you need",
      needs: ["SAP Business One on your own server, with its Service Layer.", "Confire's agent on your SAP server (Windows).", "For external AI: a Claude or ChatGPT account that supports MCP connectors."],
      faq: [
        { q: "Can ChatGPT or Claude connect to SAP Business One?", a: "Yes, through Confire's MCP server, with your own permissions. It reads and totals your data; anything it would change is shown to you first and posted only when you accept." },
        { q: "Which AI does Confire's assistant use?", a: "Claude, by Anthropic. Asked about SAP, it reads what you ask for, with your permissions." },
        { q: "Are the figures the AI's?", a: "No. Every figure is computed by SAP; the AI only describes what to compute." },
        { q: "Can I build SAP Business One reports without Crystal Reports or SQL?", a: "Yes. Ask Confire's assistant for the report in words. SAP computes every figure, and you save it with a filter bar and a tile on your home page." },
        { q: "Is MCP where saved reports are built?", a: "No. Over MCP an AI reads, totals and proposes changes; saved reports are built in Confire's own assistant." },
      ],
    },
  },
  es: {
    "sap-business-one-cpq": {
      name: "CPQ para SAP Business One",
      title: "CPQ para SAP Business One: configure, valore y oferte con sus propios datos de SAP",
      description: "Confire es un CPQ para fabricantes con SAP Business One en sus servidores: lee la petición del cliente, configura con sus reglas, valora con su lista de materiales, rutas y tarifas, y crea la oferta una sola vez.",
      h1: "CPQ para SAP Business One, pensado para fabricantes",
      answer: "Confire es una herramienta CPQ (configurar, valorar, ofertar) para fabricantes que tienen SAP Business One en su propio servidor. Lee la petición del cliente (un correo, un PDF o un plano), configura el producto con sus reglas, lo valora con su lista de materiales, las rutas de Beas y las listas de precios de SAP, y crea la oferta de ventas en SAP Business One una sola vez. Las credenciales de SAP nunca salen de su servidor.",
      stepsTitle: "Cómo se oferta con Confire",
      steps: [
        { title: "Leer la petición", body: "Suelte el correo, el PDF o el plano del cliente. La IA rellena la configuración e indica el origen de cada valor; si falta algo, pregunta en lugar de suponer." },
        { title: "Configurar con sus reglas", body: "Parámetros, reglas, lista de materiales y rutas en un solo modelo. Una opción que incumple una regla queda descartada antes de que nadie la elija." },
        { title: "Valorar con SAP", body: "Coste y precio por cantidad, con su lista de materiales, rutas de Beas y listas de precios de SAP. Un precio que falta se señala, nunca se oculta." },
        { title: "Crear en SAP una vez", body: "La oferta llega a SAP Business One con sus líneas y alternativas. Una clave comprobada antes de cada envío evita que un reintento cree otra." },
      ],
      compareTitle: "Ofertar hoy, y con Confire",
      compareCols: ["", "Hoja de cálculo y teclear", "Confire"],
      compare: [
        ["La petición", "Leída y tecleada a mano", "Rellenada por IA, con el origen de cada valor"],
        ["Las reglas", "En la cabeza de un ingeniero", "En un modelo que comprueba cada opción"],
        ["El precio", "Una copia de las tarifas del año pasado", "Lista de materiales, rutas y tarifas de SAP, por cantidad"],
        ["En SAP", "Tecleada otra vez", "Creada una vez, con alternativas"],
        ["Después", "Preguntar a todos cómo va", "Una línea de tiempo de la petición a la factura"],
      ],
      needsTitle: "Qué necesita",
      needs: ["SAP Business One en su propio servidor, con su Service Layer.", "El agente de Confire en su servidor de SAP (Windows): un instalador y un código de emparejamiento, sin puertos de entrada.", "Beas Manufacturing si quiere costes de rutas; sin él, los costes salen de la lista de materiales y las tarifas.", "Microsoft 365, opcional, para enviar las ofertas desde su propio buzón."],
      faq: [
        { q: "¿Qué es un CPQ?", a: "Configurar, valorar, ofertar: software que convierte las opciones de un producto en una configuración válida, la valora y genera la oferta. Confire lo hace con los datos de SAP Business One y crea allí la oferta." },
        { q: "¿Confire sustituye a SAP Business One?", a: "No. SAP Business One sigue siendo su ERP. Confire lee sus artículos, listas de materiales y tarifas, y escribe en él las ofertas y pedidos que crea." },
        { q: "¿Funciona con SAP Business One instalado en sus servidores?", a: "Sí, para eso está hecho. Un pequeño agente en su servidor de SAP conecta Confire con el Service Layer, sin abrir nada en su cortafuegos." },
        { q: "¿Puede crear la misma oferta dos veces?", a: "No. Cada oferta lleva una clave en SAP que se comprueba antes de crear nada, así que un doble clic o una conexión perdida nunca crean una segunda." },
        { q: "¿Cuánto se tarda en empezar?", a: "El agente se instala en minutos. Modelar su primer producto es para lo que sirve la demo de 30 minutos." },
      ],
    },
    "beas-quoting": {
      name: "Ofertas con Beas",
      title: "Ofertas con Beas Manufacturing: costes de rutas en cada oferta de SAP Business One",
      description: "Confire valora productos configurados con su lista de materiales y sus rutas de Beas, por cantidad, y crea la oferta en SAP Business One. Hecho por alguien que implanta SAP Business One con Beas.",
      h1: "Ofertas con costes de rutas de Beas, valoradas en minutos",
      answer: "Con Beas Manufacturing sobre SAP Business One, el coste real de un producto configurado incluye su ruta, no solo sus materiales. Confire modela su producto una vez, con sus parámetros, reglas, lista de materiales y ruta de Beas, y valora cada configuración por cantidad con esas operaciones y sus listas de precios de SAP. La oferta se crea en SAP Business One, y la petición sigue al pedido hasta producción en Beas.",
      stepsTitle: "De una ruta de Beas a una oferta",
      steps: [
        { title: "Modelar el producto una vez", body: "Parámetros, reglas, lista de materiales y ruta de Beas en un modelo que es de sus ingenieros, comprobado en cada guardado." },
        { title: "Configurar la petición", body: "El correo del cliente rellena la configuración; sus reglas descartan lo que no se puede fabricar." },
        { title: "Coste por cantidad", body: "Materiales de la lista de materiales, operaciones de la ruta de Beas, precios de sus tarifas de SAP: en cada cantidad que oferta." },
        { title: "Crear y seguir", body: "La oferta se crea en SAP una vez. Cuando se pide y entra en producción en Beas, la petición lo muestra." },
      ],
      compareTitle: "Calcular el coste de un producto configurado",
      compareCols: ["", "A mano", "Confire"],
      compare: [
        ["Materiales", "Buscados artículo a artículo", "De la lista de materiales de la configuración"],
        ["Operaciones", "Estimadas por experiencia", "De la ruta de Beas"],
        ["Cantidades", "Un precio, ajustado a ojo", "Coste y precio en cada cantidad"],
        ["En SAP", "Tecleada otra vez", "Creada una vez"],
      ],
      needsTitle: "Qué necesita",
      needs: ["SAP Business One en su propio servidor con Beas Manufacturing.", "Las listas de materiales y rutas de sus productos, o las reglas para obtenerlas: el primer modelo lo hacemos con usted.", "El agente de Confire en su servidor de SAP (Windows), sin puertos de entrada."],
      faq: [
        { q: "¿Necesito Beas para usar Confire?", a: "No. Con Beas, Confire también calcula el coste de sus rutas. Sin él, los costes salen de la lista de materiales y de sus listas de precios de SAP." },
        { q: "¿Confire crea órdenes de fabricación en Beas?", a: "No. Confire crea ofertas y pedidos en SAP Business One; la producción sigue en Beas, y Confire muestra cuándo empieza." },
        { q: "¿Puede ofertar comercial sin el ingeniero?", a: "Sí. Las reglas del ingeniero están en el modelo, así que cada configuración que monta comercial es una que la planta puede fabricar." },
        { q: "¿Quién hace el modelo?", a: "Sus ingenieros o administradores, en el editor de modelos de Confire. En la demo hacemos el primero con usted." },
      ],
    },
    "ai-for-sap-business-one": {
      name: "IA para SAP Business One",
      title: "IA para SAP Business One: pregunte a su ERP con sus palabras, con Confire, Claude o ChatGPT",
      description: "Pregunte a SAP Business One con sus palabras, en el asistente de Confire o desde su propio Claude o ChatGPT por MCP. SAP calcula cada cifra; nada se crea sin su aceptación.",
      h1: "IA para SAP Business One: pregunte a su ERP con sus palabras",
      answer: "Confire conecta la IA con SAP Business One instalado en sus servidores de dos formas: su propio asistente, y un servidor MCP que permite a su Claude o ChatGPT leer y totalizar sus datos de SAP con sus permisos. SAP calcula cada cifra, y cualquier cambio que la IA propondría se le muestra antes y solo se crea cuando usted lo acepta. Por MCP, una IA lee, totaliza y propone; los informes guardados se hacen en el asistente de Confire.",
      stepsTitle: "Cómo funciona",
      steps: [
        { title: "Conecte SAP una vez", body: "Un pequeño agente en su servidor de SAP guarda el acceso y solo reenvía una lista de peticiones permitidas, hacia fuera, sin puertos de entrada." },
        { title: "Pregunte con sus palabras", body: "En el asistente de Confire, o desde Claude o ChatGPT con el servidor MCP de Confire, cada persona con sus propios permisos de SAP." },
        { title: "SAP calcula las cifras", body: "Totales y recuentos los calcula el propio SAP; la IA nunca suma." },
        { title: "Usted acepta cada cambio", body: "Un cambio se muestra antes y después, y solo se crea al pulsar Crear. Una IA que no puede preguntar no crea nada." },
      ],
      compareTitle: "Sacar respuestas de SAP",
      compareCols: ["", "Hoy", "Con Confire"],
      compare: [
        ["Un informe nuevo", "Crystal Reports o SQL, de quien los sepa", "Pedido con sus palabras, guardado con barra de filtros"],
        ["Una cifra rápida", "Exportar y hoja de cálculo", "Preguntada, y calculada por SAP"],
        ["Un cambio en SAP", "Abrir y editar a mano", "Propuesto, y creado cuando usted acepta"],
        ["Su propia IA", "Sin acceso al ERP", "Claude o ChatGPT por MCP, con sus permisos"],
      ],
      needsTitle: "Qué necesita",
      needs: ["SAP Business One en su propio servidor, con su Service Layer.", "El agente de Confire en su servidor de SAP (Windows).", "Para una IA externa: una cuenta de Claude o ChatGPT que admita conectores MCP."],
      faq: [
        { q: "¿Puede ChatGPT o Claude conectarse a SAP Business One?", a: "Sí, con el servidor MCP de Confire y sus propios permisos. Lee y totaliza sus datos; cualquier cambio se le muestra antes y solo se crea cuando usted acepta." },
        { q: "¿Qué IA usa el asistente de Confire?", a: "Claude, de Anthropic. Cuando pregunta por SAP, lee lo que usted pide, con sus permisos." },
        { q: "¿Las cifras son de la IA?", a: "No. Cada cifra la calcula SAP; la IA solo describe qué calcular." },
        { q: "¿Puedo hacer informes de SAP Business One sin Crystal Reports ni SQL?", a: "Sí. Pida el informe con sus palabras al asistente de Confire. SAP calcula cada cifra, y usted lo guarda con una barra de filtros y un mosaico en su página de inicio." },
        { q: "¿Los informes guardados se hacen por MCP?", a: "No. Por MCP una IA lee, totaliza y propone cambios; los informes guardados se hacen en el asistente de Confire." },
      ],
    },
  },
};
