# Memoria descriptiva del software TicketBAI «Confire»

Declaración de alta en el Registro de software TicketBAI de la Diputación Foral de Gipuzkoa
(artículo 10.4 de la Orden Foral 521/2020; artículos 122 bis NFIS y 113 bis NFIRPF, en la redacción de
la Norma Foral 3/2020).

| | |
|---|---|
| Entidad desarrolladora | **[RAZÓN SOCIAL]** — NIF **[NIF]** |
| Domicilio | **[DOMICILIO FISCAL]** |
| Persona de contacto | **[NOMBRE, CARGO, TELÉFONO, CORREO]** |
| Nombre del software | Confire |
| Versión | 1.0 |
| Fecha | **[FECHA]** |

## 0. Objeto y ámbito

Confire es una plataforma SaaS (software como servicio) de presupuestación para fabricantes que usan
SAP Business One. Este registro se refiere únicamente a su **módulo de facturación**, con el que la
entidad desarrolladora emite **sus propias facturas** a sus clientes (las empresas suscritas a la
plataforma). El software no se comercializa ni se cede a terceros como software de facturación: la
entidad desarrolladora y la obligada tributaria que lo utiliza son la misma persona jurídica.

El módulo está desarrollado íntegramente por la entidad desarrolladora (generación del XML, firma
XAdES, encadenamiento, envío y código QR), sin componentes de facturación de terceros.

## a) Tipo de software

**Aplicación con arquitectura distribuida** (aplicación web), no de escritorio:

- **Servidor** (Linux, contenedores Docker, en un centro de datos de la Unión Europea): genera, firma,
  encadena, almacena y remite los ficheros TicketBAI, y genera la factura en PDF. Toda la lógica
  TicketBAI se ejecuta exclusivamente aquí.
- **Cliente**: el panel de administración interno (navegador web, `https://admin.confire.ai`), al que
  solo accede el personal autorizado de la entidad (inicio de sesión con la cuenta corporativa de
  Google Workspace de su dominio y rol de operador asignado por configuración del servidor). El
  navegador no firma ni genera ficheros: solo envía las órdenes (crear borrador, emitir, reenviar,
  rectificar, anular) y muestra el resultado.
- **Base de datos**: PostgreSQL 17 en el mismo servidor.

Existe un único punto de emisión (el servidor) y, por entorno, una única cadena de facturas.

## b) Encadenamiento de los ficheros TBAI (Anexo I)

**Formato.** Ficheros de alta conformes al esquema `ticketbaiv1-2-2.xsd` (`IDVersionTBAI` = 1.2) y de
anulación conformes a `anula_ticketbaiv1-2-2.xsd`, en el orden de elementos del esquema.

**Campos de encadenamiento.** Cada fichero de alta, salvo el primero emitido por el software, incluye en
`HuellaTBAI/EncadenamientoFacturaAnterior` los datos de la factura inmediatamente anterior:

| Campo | Contenido |
|---|---|
| `SerieFacturaAnterior` | Serie de la factura anterior |
| `NumFacturaAnterior` | Número de la factura anterior |
| `FechaExpedicionFacturaAnterior` | Su fecha de expedición (dd-mm-aaaa) |
| `SignatureValueFirmaFacturaAnterior` | Los 100 primeros caracteres de su `SignatureValue` |

El primer fichero de la cadena no lleva el bloque `EncadenamientoFacturaAnterior`. `HuellaTBAI`
incluye además el bloque `Software` (`LicenciaTBAI`, NIF de `EntidadDesarrolladora`, `Nombre`,
`Version`).

**Series.** El software usa dos series, con numeración correlativa y sin saltos dentro de cada una:
`F<año>` para facturas ordinarias y `R<año>` para facturas rectificativas (p. ej. `F2026-1`,
`R2026-1`). **Hay una sola cadena para todas las series**: cada factura se encadena con la última
emitida por el software, sea de la misma serie o de otra. Así, una rectificativa `R2026-1` emitida
tras `F2026-7` se encadena a esta, y la siguiente ordinaria `F2026-8` se encadena a `R2026-1`.

**Garantía de una cadena lineal.** La última factura emitida (serie, número, fecha y 100 caracteres de
firma) se guarda en un registro único que se bloquea en exclusiva (`SELECT … FOR UPDATE`) durante
toda la emisión. En una sola transacción se asigna el número, se genera y firma el XML y se actualiza
ese registro. Dos emisiones simultáneas no pueden, por tanto, encadenarse a la misma factura ni
recibir el mismo número; un índice único (entorno, serie, número) lo impide además a nivel de base de
datos.

**Sin encadenar sobre un fichero no aceptado.** Mientras exista alguna factura cuyo fichero no conste
como recibido por la Hacienda Foral, el software rechaza emitir otra. Una factura pendiente
(servicio no disponible, error de red) se reenvía con el **mismo fichero**; una factura rechazada se
corrige y se vuelve a firmar con la misma serie, número y factura anterior, siempre que no se haya
encadenado ninguna otra después.

**Anulaciones.** Los ficheros de anulación no forman parte de la cadena (no llevan
`EncadenamientoFacturaAnterior`) ni alteran el registro de la última factura.

**Entornos.** Las pruebas en el entorno de pre-producción de la Hacienda Foral tienen numeración y
cadena propias, separadas de las de producción; ninguna factura de pruebas se encadena con una real
ni se muestra a un cliente.

## c) Firma del fichero TBAI (Anexo III)

**Formato de firma.** XAdES-EPES, firma *enveloped* (la firma es el último hijo del elemento raíz del
fichero), conforme a la política de firma TicketBAI:

| Elemento | Valor |
|---|---|
| Canonicalización | C14N 1.0 inclusiva (`http://www.w3.org/TR/2001/REC-xml-c14n-20010315`) |
| Algoritmo de firma | RSA-SHA256 (`http://www.w3.org/2001/04/xmldsig-more#rsa-sha256`) |
| Resumen | SHA-256 |
| Transformaciones de la referencia al documento | `enveloped-signature` + C14N inclusiva, `URI=""` |
| Segunda referencia | `SignedProperties` (tipo `http://uri.etsi.org/01903#SignedProperties`) |
| `SignedSignatureProperties` | `SigningTime`, `SigningCertificateV2` (SHA-256 del certificado), `SignaturePolicyIdentifier` |
| `SignedDataObjectProperties` | `DataObjectFormat` con `MimeType` `text/xml` |
| `KeyInfo` | Certificado X.509 del firmante |

**Política de firma declarada.**

- Identificador y URI (`SigPolicyId/Identifier` y `SPURI`): `https://www.gipuzkoa.eus/ticketbai/sinadura`
- Huella (`SigPolicyHash`, SHA-256, en Base64): `4LDJbY5hqHHHX858s9QV1P8yVGzo6H23P/iNRRv+PnQ=`,
  correspondiente al documento «TicketBAI – Política de firma v1.2».

**Tipos de certificado admitidos.** Certificados electrónicos cualificados emitidos por prestadores
reconocidos (Izenpe, FNMT-RCM u otros) a nombre de la obligada tributaria emisora: de representante
de persona jurídica, de entidad o de dispositivo/sello, siempre con **clave RSA**. El certificado se
proporciona en un fichero PKCS#12 (.p12/.pfx) con su contraseña.

**Arquitectura de firma.** Firma centralizada en el servidor, con un único certificado: el de la
propia emisora.

1. El personal autorizado carga el fichero PKCS#12 y su contraseña en el panel. El servidor comprueba
   que la contraseña es correcta y que el fichero contiene una clave RSA y su certificado, y los
   guarda **cifrados** (AES-256-GCM, con clave del servidor). El panel solo muestra el titular, el
   emisor y la fecha de caducidad; nunca devuelve el fichero ni la contraseña.
2. Al emitir, el servidor descifra el certificado en memoria y firma. El panel avisa 30 días antes de
   la caducidad y **rechaza emitir con un certificado caducado**.
3. El mismo certificado autentica la conexión HTTPS (certificado de cliente TLS) en la remisión a la
   Hacienda Foral.

**Proceso de firma.** El XML se genera directamente en forma canónica (sin declaración XML, sin
espacios entre elementos, elementos vacíos como `<a></a>`, un único espacio de nombres declarado en la
raíz). Así, el resumen del documento es el SHA-256 de esa misma cadena. A continuación se calcula el
resumen de `SignedProperties` canonicalizadas, se construye `SignedInfo`, se firma con RSA-SHA256 y se
inserta el elemento `ds:Signature` antes del cierre de la raíz.

**Verificación.** Las pruebas automáticas del software validan cada fichero firmado contra el esquema
1.2.2 (xmllint) y verifican la firma de forma independiente con xmlsec1. Antes de pasar a producción,
un procedimiento remite facturas de prueba (alta y anulación) a la pre-producción de la Hacienda
Foral y considera fallo cualquier rechazo o aviso.

## d) Facturas que genera el software

- **Facturas completas (ordinarias)**: `FacturaSimplificada` = N. El software **no emite facturas
  simplificadas** ni facturas emitidas por terceros o por el destinatario
  (`EmitidaPorTercerosODestinatario` = N), ni con varios destinatarios.
- **Facturas rectificativas** de facturas completas, siempre **por diferencias**
  (`FacturaRectificativa/Tipo` = I), con la causa `R1`–`R4` y referencia a la factura rectificada
  (`FacturasRectificadasSustituidas`). Serie propia `R<año>`.
- **Anulación** de una factura emitida por error, mediante fichero de anulación.
- Régimen de IVA general (`ClaveRegimenIvaOpTrascendencia` = 01), operaciones sujetas y no exentas
  (`S1`), con desglose por tipo impositivo. Destinatarios: empresas con NIF español.
- **Soporte**: la factura es un PDF (A4, en castellano) que se envía por correo electrónico al
  destinatario y que este puede imprimir. Se genera **una sola vez**, tras la recepción del fichero
  por la Hacienda Foral, y se conserva sin modificaciones. Las facturas del entorno de pruebas llevan
  la marca «FACTURA DE PRUEBA — SIN VALIDEZ».

## e) Identificativo TicketBAI y código QR (Anexo V)

- **Identificativo TBAI**: `TBAI-<NIF emisor>-<ddmmaa de expedición>-<13 primeros caracteres de la
  firma>-<CRC-8>`, con el CRC-8 calculado sobre todo lo anterior.
- **Contenido del QR**: la URL de cotejo de la Hacienda Foral
  (`https://tbai.egoitza.gipuzkoa.eus/qr/`) con los parámetros `id` (identificativo TBAI), `s`
  (serie), `nf` (número), `i` (importe total, idéntico al `ImporteTotalFactura` del fichero) y `cr`
  (CRC-8 de la URL anterior).
- **Ubicación**: en el **pie de cada página** de la factura, centrado, en **orientación vertical**:
  el identificativo TBAI en una línea y el código QR inmediatamente debajo.
- **Código QR**: **35 × 35 mm** (dentro del rango 30–40 mm), nivel de corrección de errores **M**.
- Las vistas previas internas de borradores o de facturas aún no recibidas no llevan ni QR ni
  identificativo (llevan la marca de agua «BORRADOR» o «SIN RECIBIR»); nunca se envían.

## f) Opción de verificación presencial (artículo 8)

En el panel de administración, menú **[RUTA DE LA PANTALLA, p. ej. «Ajustes → Acerca de TicketBAI»]**,
una única pantalla muestra:

- NIF y razón social de la entidad desarrolladora: **[NIF]** — **[RAZÓN SOCIAL]**
- Nombre y versión del software: Confire 1.0
- Licencia TicketBAI, con los cinco últimos caracteres ocultos (p. ej. `TBAIGI0000000*****`)
- La declaración responsable siguiente:

> **[RAZÓN SOCIAL]**, con NIF **[NIF]**, como entidad desarrolladora del software Confire, versión 1.0,
> declara bajo su responsabilidad que dicho software cumple todas las condiciones y requisitos
> relativos al sistema TicketBAI establecidos en la Norma Foral 3/2020, de 6 de noviembre, en el
> Decreto Foral y la Orden Foral 521/2020 que la desarrollan y en sus especificaciones técnicas y
> funcionales.

## g) Almacenamiento de los ficheros TBAI

- Cada factura es un registro en PostgreSQL que guarda: el **fichero de alta firmado** tal como se
  remitió, su `SignatureValue`, el identificativo TBAI, la URL del QR, la respuesta de la Hacienda
  Foral (estado, CSV y mensajes de validación, avisos incluidos), los datos del emisor y del
  destinatario copiados en el momento de la emisión, la factura anterior a la que se encadenó y el PDF
  entregado. Si se anula, guarda también el **fichero de anulación** firmado y su respuesta.
- **Inalterabilidad**: una factura emitida no se puede borrar (solo se borran borradores sin número)
  ni editar. Las únicas reescrituras posibles son la de una factura rechazada por la Hacienda Foral,
  antes de que se encadene otra tras ella, y la marca de pagada. Una factura emitida sobrevive a la
  baja del cliente: la base de datos impide borrar a un cliente que tenga facturas.
- **Copias de seguridad**: volcado completo diario de la base de datos a un almacenamiento de objetos
  externo (Cloudflare R2, región UE), con aviso automático si una copia no se completa.
- **Acceso**: solo el personal autorizado desde el panel (que permite descargar el XML y el PDF de cada
  factura). Cada cliente ve únicamente sus propias facturas de producción recibidas, en PDF.
- **Conservación**: durante el plazo de prescripción establecido en la Norma Foral General
  Tributaria, y en todo caso mientras pueda requerirlo la Administración tributaria.
