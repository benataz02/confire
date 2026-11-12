// DRAFT: owner review (spec §15)
import type { Dict } from "./index.ts";

// Usted and SAP Business One's own Spanish ("oferta de ventas"), like the app and the portal.

export const es: Dict = {
  meta: {
    title: "Confire: ofertas con IA para fabricantes con SAP Business One",
    description: "Confire convierte el correo o el PDF de un cliente en una oferta de SAP Business One configurada y con precio, en minutos. Para fabricantes con SAP Business One y Beas.",
    ogAlt: "Confire: de la petición del cliente a una oferta de SAP con precio, en minutos.",
  },
  skip: "Ir al contenido",
  nav: {
    main: "Principal", product: "Producto", security: "Seguridad", signIn: "Iniciar sesión", demo: "Pedir una demo",
    menu: "Menú", language: "Idioma", home: "Inicio de Confire", solutions: "Soluciones",
  },
  hero: {
    docTitle: "Oferta de ventas",
    docNo: "N.º 10482 · SAP Business One",
    title: "De la petición del cliente a una oferta de SAP con precio.",
    titleAi: "En minutos.",
    offer: ["Véalo con uno de sus propios productos.", "30 minutos.", "Traiga una petición real de un cliente."],
    demo: "Pedir una demo",
    see: "Ver el producto",
    label: "Oferta de ventas 10482 para Nordic Handling AS: cuatro transportadores, tres líneas rellenadas a partir del correo del cliente, total 41.960,00 EUR, creada en SAP Business One.",
    fields: {
      customer: "Cliente",
      date: "Fecha",
      validUntil: "Válida hasta",
      priceList: "Lista de precios",
    },
    values: {
      customer: "Nordic Handling AS",
      date: "11 nov 2026",
      validUntil: "30 nov 2026",
      priceList: "1 · Margen 32 %",
    },
    cols: {
      item: "Artículo",
      text: "Descripción",
      qty: "Cant.",
      price: "Precio",
    },
    lines: ["Bastidor 12 m, inoxidable", "Accionamiento estándar 5,5 kW", "Banda 800 mm PV"],
    total: "Total",
    filled: "Rellenado a partir del correo del cliente",
    posted: "Creada en SAP",
    mail: {
      label: "Petición del cliente",
      subject: "Oferta: 4 transportadores",
      body: "Hola, necesitamos [4 transportadores], [de 12 m de largo|1] con una [banda de 800 mm|3] y un [motor de 5,5 kW|2]. Entrega en marzo.",
    },
  },
  strip: {
    label: "Funciona con",
    items: ["SAP Business One", "Beas Manufacturing", "Microsoft 365", "Claude", "ChatGPT"],
    note: "Confire no está afiliada a SAP.",
  },
  problem: {
    title: "Una oferta no debería depender del único ingeniero que conoce las reglas.",
    pains: [
      {
        title: "Sacar la oferta",
        body: "Un buzón, una hoja de cálculo y el único ingeniero que conoce las reglas. Después alguien la teclea a mano en SAP, y se ha ido una semana.",
        attachment: {
          label: "Petición del cliente",
          subject: "RE: RE: ¿Oferta para 4 transportadores?",
          body: "¿Hay novedades de nuestra oferta? Tenemos que decidir esta semana.",
        },
      },
      {
        title: "Y luego nadie ve en qué punto está",
        body: "Una vez enviada, su equipo pregunta por los pasillos y su cliente escribe para preguntar. La respuesta está en SAP, para quien sepa dónde buscar.",
        attachment: {
          label: "Cliente",
          subject: "¿Estado del pedido?",
          body: "¿Ha salido ya nuestro pedido? ¿Nos pueden enviar el albarán?",
        },
      },
    ],
  },
  work: {
    title: "Cómo trabajamos con usted.",
    cards: [
      {
        title: "Una demo con su producto",
        body: "30 minutos. Traiga una petición real de un cliente: modelamos uno de sus productos y lo ofertamos en directo.",
        link: "Pedir una demo",
      },
      {
        title: "La seguridad, primero",
        body: "Las credenciales de SAP se quedan en su servidor. Un pequeño agente solo reenvía una lista cerrada de peticiones, hacia fuera, sin puertos de entrada.",
        link: "Cómo funciona la conexión",
      },
      {
        title: "Lo ponemos en marcha con usted",
        body: "Un instalador en su servidor de SAP y un código de vinculación. Construimos su primer modelo con usted.",
        link: "Sobre la puesta en marcha",
      },
    ],
  },
  founder: {
    title: "Hecho por alguien que implanta SAP Business One en plantas.",
    lead: "Hablará con la persona que ha creado Confire. Los problemas que hay detrás:",
    role: "Empleado de ventas",
    solved: [
      "Implantar SAP Business One con Beas Manufacturing de principio a fin, del primer taller a la puesta en marcha.",
      "Calcular costes estándar a partir de las operaciones reales de producción.",
      "Poner en marcha un sistema de gestión de la producción en una planta.",
      "Construir los informes que la gente necesitaba sacar de SAP.",
      "Desarrollar aplicaciones web sobre las API del ERP.",
    ],
  },
  faq: {
    title: "Lo que preguntan los compradores.",
    lead: "¿Otra duda? Pregúntela en la demo, con su propia instalación delante.",
    items: [
      {
        q: "¿Confire funciona con SAP Business One en local?",
        a: "Sí, para eso está hecho. Un pequeño agente en su servidor de SAP conecta Confire con el Service Layer, sin abrir nada en su cortafuegos.",
      },
      {
        q: "¿Necesito Beas?",
        a: "No. Con Beas, Confire también costea sus rutas. Sin Beas, los costes salen de la lista de materiales y de sus listas de precios de SAP.",
      },
      {
        q: "¿Qué IA utiliza y qué ve?",
        a: "Claude, de Anthropic. Al rellenar una oferta ve la petición que usted suelta y el producto que rellena. Si le pregunta por SAP, lee lo que usted pide, con sus permisos, y no crea nada sin que lo acepte.",
      },
      {
        q: "¿Qué pasa si SAP no está disponible?",
        a: "Sigue configurando y calculando precios con la copia que Confire guarda de sus opciones y precios. La creación en SAP espera a que vuelva.",
      },
      {
        q: "¿Puede crear la misma oferta dos veces?",
        a: "No. Cada oferta lleva una clave en SAP que se comprueba antes de crear nada, así que un doble clic o una conexión perdida nunca crean una segunda.",
      },
      {
        q: "¿Pueden usarlo mis clientes?",
        a: "Sí, a través de su propio portal, por invitación. Piden, aprueban y siguen sus propias ofertas, pedidos, entregas y facturas, y no ven las de nadie más.",
      },
      {
        q: "¿Puedo crear informes de SAP Business One sin Crystal Reports ni SQL?",
        a: "Sí. Pida el informe al asistente de Confire con sus palabras. SAP calcula cada cifra y usted lo guarda con una barra de filtros y un mosaico en su página de inicio.",
      },
      {
        q: "¿Pueden Claude o ChatGPT leer mi SAP Business One?",
        a: "Sí, a través del servidor MCP de Confire y con sus propios permisos. Lee y suma sus datos; todo lo que cambiaría se le muestra antes y solo se crea cuando usted lo acepta.",
      },
      {
        q: "¿Cuánto se tarda en ponerlo en marcha?",
        a: "El agente se instala en minutos. Modelar su primer producto es para lo que sirve la demo.",
      },
    ],
  },
  demo: {
    title: "Véalo con uno de sus propios productos.",
    founder: { role: "Fundador · País Vasco", lead: "Hablará con quien ha creado Confire.", text: "He dirigido cuatro implantaciones completas de SAP Business One y Beas en fabricantes de España y Alemania, y tengo la certificación avanzada de Beas Manufacturing." },
    next: [
      { title: "Respondemos en un día laborable", text: "Para fijar una hora que le venga bien." },
      { title: "Una llamada de 30 minutos", text: "Traiga una petición real de un cliente." },
      { title: "Modelamos uno de sus productos", text: "Y lo ofertamos, en directo." },
    ],
    name: "Nombre",
    email: "Correo de trabajo",
    company: "Empresa",
    setup: "Su instalación",
    setups: ["SAP Business One", "SAP Business One + Beas", "Otra"],
    message: "¿Qué oferta hoy?",
    placeholder: "Transportadores, mesas elevadoras, maquinaria a medida…",
    required: "obligatorio",
    privacy: "Solo lo usaremos para responderle.",
    privacyLink: "Privacidad",
    submit: "Pedir una demo",
    sending: "Enviando…",
  },
  solutions: {
    "ai-quoting": {
      name: "Autoconfiguración con IA",
      line: "Un correo, PDF o plano se convierte en una configuración rellenada.",
      title: "Ofertas con IA para SAP Business One: la petición rellena la configuración",
      lead: "Suelte el correo, PDF o plano de un cliente. Confire rellena la configuración, indica de dónde sale cada valor y pregunta cuando falta algo.",
    },
    "configurator": {
      name: "Configurador y modelador",
      line: "Sus reglas, lista de materiales y rutas, con precios de SAP.",
      title: "Un configurador de producto para SAP Business One, con precios de sus propios datos",
      lead: "Modele sus productos una vez: reglas, lista de materiales, rutas de Beas y listas de precios de SAP. Cada configuración se valida y se costea por cantidad, y puede seguir ofertando aunque SAP no esté disponible.",
    },
    "sap-quotations": {
      name: "Ofertas en SAP",
      line: "Creadas una sola vez, copiadas a pedido, enviadas desde su Microsoft 365.",
      title: "Ofertas de ventas en SAP Business One, creadas una sola vez",
      lead: "La oferta llega a SAP como si la hubiera tecleado: una sola vez, con alternativas en una misma oferta, copiada a pedido, impresa con el formato de SAP y enviada desde su buzón de Microsoft 365.",
    },
    "customer-portal": {
      name: "Portal de clientes",
      line: "Sus clientes piden, aprueban y siguen sus propios documentos.",
      title: "Un portal de clientes para SAP Business One",
      lead: "Invite a sus clientes. Piden un producto configurado, aprueban su oferta y ven sus propios pedidos, entregas y facturas, y los de nadie más.",
    },
    "project-tracking": {
      name: "Seguimiento de proyectos",
      line: "De la petición a la factura en una sola línea de tiempo, para usted y para el cliente.",
      title: "Seguimiento de proyectos de la petición a la factura",
      lead: "Cada petición tiene una línea de tiempo: la oferta, el pedido, la entrega y la factura tal como los registra SAP, con comentarios y archivos. Su equipo y su cliente ven la misma historia.",
    },
    "reports": {
      name: "Informes",
      line: "Pídalo con palabras; SAP calcula cada cifra.",
      title: "Informes de SAP Business One, pedidos con palabras",
      lead: "Pida al asistente de Confire el informe que necesita. SAP calcula cada cifra; obtiene un informe guardado con barra de filtros y un mosaico en su página de inicio. Sin Crystal Reports ni SQL.",
    },
    "ask-your-sap": {
      name: "Pregunte a su SAP",
      line: "El asistente, o Claude y ChatGPT a través de MCP.",
      title: "Pregunte a SAP Business One con sus palabras: el asistente y un servidor MCP",
      lead: "Pregunte al asistente de Confire, o a su propio Claude o ChatGPT a través del servidor MCP de Confire. Lee y suma sus datos de SAP, y todo lo que cambiaría espera a que usted lo acepte.",
    },
    "security": {
      name: "Seguridad y conexión con SAP",
      line: "Las credenciales se quedan en su servidor. Sin puertos de entrada.",
      title: "Conectar SAP Business One de forma segura: las credenciales nunca salen de su servidor",
      lead: "Un pequeño agente en su servidor de SAP guarda el usuario y solo reenvía una lista cerrada de peticiones, hacia fuera y por un túnel cifrado. No se abre nada en su cortafuegos.",
    },
  },
  footer: {
    about: "Ofertas con IA para fabricantes con SAP Business One.",
    product: "Producto",
    company: "Empresa",
    contact: "Contacto",
    legal: "Legal",
    languages: "Idiomas",
    trademark: "SAP y SAP Business One son marcas de SAP SE. Confire no está asociado a SAP.",
    illustrative: "Las cifras de las imágenes del producto son ilustrativas.",
  },
  legal: { privacy: "Privacidad", "legal-notice": "Aviso legal", cookies: "Cookies" },
  consent: {
    title: "Cookies",
    text: "Nos gustaría medir qué anuncios de LinkedIn y Meta le traen hasta aquí. Para ello se usan cookies de esas empresas.",
    details: "Detalles",
    reject: "Rechazar",
    accept: "Aceptar",
    settings: "Configurar cookies",
  },
  thanks: {
    title: "Gracias",
    description: "Su solicitud de demo ha llegado a Confire.",
    heading: "Gracias. Le escribiremos pronto.",
    text: "Su solicitud nos ha llegado. Respondemos en un día laborable para fijar la hora de la demo.",
    back: "Volver al inicio",
  },
  demoError: {
    title: "Solicitud no enviada",
    description: "Su solicitud de demo no se ha podido enviar.",
    heading: "Algo ha fallado.",
    text: "Su solicitud no nos ha llegado.",
    writeTo: "Escríbanos a",
    tryLater: "Vuelva a intentarlo dentro de un rato.",
    retry: "Volver al formulario",
  },
  notFound: {
    title: "Página no encontrada",
    description: "Esta página no existe.",
    heading: "Esta página no existe.",
    text: "Puede que el enlace sea antiguo o que la dirección esté mal escrita.",
    back: "Ir al inicio",
  },
};
