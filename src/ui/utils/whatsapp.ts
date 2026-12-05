/**
 * Generador Agnóstico de URLs de WhatsApp.
 * Este módulo centraliza la construcción de enlaces seguros hacia la API de WhatsApp (wa.me).
 * No contiene reglas de negocio ni textos estáticos; todo el contenido se inyecta desde la capa de configuración.
 */
import { WHATSAPP_TEMPLATES, type WhatsAppAction } from '@/config/whatsapp.config';

/** URL base de la API de WhatsApp. */
const WA_BASE  = 'https://wa.me';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface WhatsAppPetParams {
  /** Nombre o título del elemento (producto, servicio, registro). */
  petName: string;
  /** Identificador único en la base de datos (ej: "record-1718293049"). */
  petId: string;
  /** URL absoluta de la vista de detalle. Si se omite, se construye usando window.location.origin. */
  fichaUrl?: string;
}

// ─── Función interna ──────────────────────────────────────────────────────────

/** Limpia el número de teléfono removiendo caracteres no numéricos (+, espacios, guiones). */
export function cleanPhoneNumber(phone: string): string {
  if (!phone) return '';
  return phone.replace(/\D/g, '');
}

/**
 * Normaliza un número telefónico al formato internacional de `wa.me` (sin `+` ni `0` inicial).
 * Si el cliente ingresó formato local venezolano (ej. `04141234567`), antepone el código de país (`58`).
 */
export function normalizeWhatsAppPhone(phone: string, defaultCountryCode = '58'): string {
  let digits = cleanPhoneNumber(phone);
  if (!digits) return '';
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('0')) {
    return `${defaultCountryCode}${digits.slice(1)}`;
  }
  if (digits.length === 10 && (digits.startsWith('4') || digits.startsWith('2'))) {
    return `${defaultCountryCode}${digits}`;
  }
  return digits;
}

/** Construye la URL final de WhatsApp aplicando codificación URI segura al mensaje. */
function buildWaUrl(phone: string, message: string): string {
  const cleanPhone = normalizeWhatsAppPhone(phone);
  if (!cleanPhone) {
    console.warn('[whatsapp.ts] El número de teléfono de destino no está configurado.');
    return '#';
  }
  // Normalize line endings to standard \n and remove double escaped \n or problematic chars
  const cleanMessage = message.replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
  return `${WA_BASE}/${cleanPhone}?text=${encodeURIComponent(cleanMessage)}`;
}

// ─── Función Genérica Centralizada ────────────────────────────────────────────

/**
 * Genera un enlace de WhatsApp dinámicamente utilizando una plantilla de la configuración.
 * 
 * @param actionKey Clave de la acción (item, generic, emergency, etc.) definida en whatsapp.config.ts
 * @param variables Diccionario de variables (Record<string, string>) a reemplazar en la plantilla.
 *                  La función es 100% flexible: iterará sobre cada llave de este objeto y buscará 
 *                  su equivalente `{llave}` en el texto para reemplazarlo globalmente mediante Regex.
 * @param overridePhone Número de teléfono de destino (inyectado dinámicamente por la UI).
 */
export function getWhatsAppUrl(
  actionKey: WhatsAppAction, 
  variables: Record<string, string> = {}, 
  overridePhone: string
): string {
  let message = WHATSAPP_TEMPLATES[actionKey] as string;

  // Reemplazo dinámico y universal de variables usando Expresiones Regulares
  for (const [key, value] of Object.entries(variables)) {
    const regex = new RegExp(`\\{${key}\\}`, 'g');
    message = message.replace(regex, value);
  }

  return buildWaUrl(overridePhone, message);
}

// ─── Wrappers de Compatibilidad para la UI ────────────────────────────────────
// Estas funciones actúan como envoltorios (wrappers) delgados para no romper los componentes visuales existentes.
// Traducen firmas de llamadas específicas a la función genérica subyacente.

/**
 * Genera el enlace de WhatsApp para solicitar más información sobre un producto.
 */
export function getPetUrl(phone: string, params: WhatsAppPetParams): string {
  const fichaUrl = params.fichaUrl ?? `${window.location.origin}/productos/${params.petId}`;
  const title = params.petName ? params.petName.charAt(0).toUpperCase() + params.petName.slice(1) : '';
  
  return getWhatsAppUrl('item', { title, id: params.petId, fichaUrl }, phone);
}

/**
 * Genera el enlace de WhatsApp para información de contacto genérica.
 */
export function getGenericInfoUrl(phone: string): string {
  return getWhatsAppUrl('generic', {}, phone);
}

export function getFooterSoporteUrl(phone: string): string {
  return getWhatsAppUrl('footer_soporte', {}, phone);
}

export function getFooterVentasUrl(phone: string): string {
  return getWhatsAppUrl('footer_ventas', {}, phone);
}

export function getFooterEstadoUrl(phone: string): string {
  return getWhatsAppUrl('footer_estado', {}, phone);
}

/**
 * Genera el enlace de WhatsApp para soporte técnico urgente o incidencias.
 */
export function getEmergencyUrl(phone: string): string {
  return getWhatsAppUrl('emergency', {}, phone);
}

/**
 * Genera el enlace de WhatsApp para alianzas, patrocinios o ventas corporativas.
 */
export function getDonationUrl(phone: string): string {
  return getWhatsAppUrl('donation', {}, phone);
}

/**
 * Genera el enlace de WhatsApp para reclutamiento o integraciones al equipo.
 */
export function getVolunteerUrl(phone: string): string {
  return getWhatsAppUrl('volunteer', {}, phone);
}

// ─── Wrappers de Servicios Técnicos Zutech ────────────────────────────────────

/** Genera el enlace de WhatsApp para agendar un Mantenimiento Preventivo. */
export function getServicioMantenimientoUrl(phone: string): string {
  return getWhatsAppUrl('service_mantenimiento', {}, phone);
}

/** Genera el enlace de WhatsApp para solicitar diagnóstico y Reparación. */
export function getServicioReparacionUrl(phone: string): string {
  return getWhatsAppUrl('service_reparacion', {}, phone);
}

/** Genera el enlace de WhatsApp para Asesoría de Compra de hardware. */
export function getServicioAsesoriaUrl(phone: string): string {
  return getWhatsAppUrl('service_asesoria', {}, phone);
}

/** Genera el enlace de WhatsApp para coordinar un Upgrade de hardware. */
export function getServicioUpgradesUrl(phone: string): string {
  return getWhatsAppUrl('service_upgrades', {}, phone);
}

/** Genera el enlace de WhatsApp para una consulta técnica general (caso especial). */
export function getServicioGeneralUrl(phone: string): string {
  return getWhatsAppUrl('service_general', {}, phone);
}

// ─── Wrapper para Checkout ────────────────────────────────────────────────────

export interface WhatsAppCheckoutParams {
  orderId: string;
  name: string;
  phone: string;
  deliveryMethod: string;
  paymentMethod: string;
  itemsText: string;
  total: string;
  deliveryInstructions: string;
  paymentInstructions: string;
}

/** Genera el enlace de WhatsApp para enviar el pedido generado en el carrito. */
export function getCheckoutUrl(phone: string, params: WhatsAppCheckoutParams): string {
  return getWhatsAppUrl('checkout', {
    orderId: params.orderId,
    name: params.name,
    phone: params.phone,
    deliveryMethod: params.deliveryMethod,
    paymentMethod: params.paymentMethod,
    items: params.itemsText,
    total: params.total,
    deliveryInstructions: params.deliveryInstructions,
    paymentInstructions: params.paymentInstructions
  }, phone);
}

export interface OrderSummaryItemInput {
  title: string;
  quantity: number;
  price: number;
}

export interface OrderWhatsAppInput {
  id: string;
  status?: string;
  revision?: number;
  edit_reason?: string | null;
  payment_method?: string | null;
  delivery_type?: string;
  delivery?: { method?: string };
  client?: { name?: string; phone?: string };
  customer_name?: string;
  customer_phone?: string;
  totalUSD?: number;
  total?: number;
  items?: OrderSummaryItemInput[] | string;
  removed_items?: OrderSummaryItemInput[] | string;
}

function parseSummaryItems(raw?: OrderSummaryItemInput[] | string): OrderSummaryItemInput[] {
  if (!raw) return [];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(raw) ? raw : [];
}

function formatPaymentLabel(method?: string | null): string {
  switch (method) {
    case 'pago_movil':
      return 'Pago Móvil';
    case 'transferencia':
      return 'Transferencia Bancaria';
    case 'zelle':
      return 'Zelle';
    case 'binance':
      return 'Binance Pay';
    case 'efectivo':
      return 'Dólares en Efectivo';
    default:
      return method || 'Por confirmar';
  }
}

/** Genera el enlace de WhatsApp para reenviar al cliente el resumen actualizado de su pedido. */
export function getOrderUpdateWhatsAppUrl(order: OrderWhatsAppInput): string {
  const customerName = order.customer_name || order.client?.name || 'Cliente';
  const customerPhone = order.customer_phone || order.client?.phone || '';
  const deliveryRaw = order.delivery_type || order.delivery?.method || 'pickup';
  const deliveryMethod = deliveryRaw === 'pickup' ? 'Pick up (Retiro en tienda)' : 'Delivery (coordinar envío)';
  const statusLabel = order.status === 'approved' ? 'Aprobado' : 'Pendiente por confirmar';
  const revisionLine = (order.revision ?? 1) > 1 ? `\n*Revisión:* #${order.revision}` : '';
  const reasonSection = order.edit_reason ? `\n*Motivo del ajuste:* ${order.edit_reason}` : '';

  const activeItems = parseSummaryItems(order.items);
  const itemsText = activeItems.length > 0
    ? activeItems
        .map((it) => `- ${it.quantity}x ${it.title} ($${((Number(it.price) || 0) * (Number(it.quantity) || 1)).toFixed(2)})`)
        .join('\n')
    : '- Sin ítems activos';

  const removedItems = parseSummaryItems(order.removed_items);
  const removedSection = removedItems.length > 0
    ? `\n\n*RETIRADOS DEL PEDIDO (NO FACTURADOS):*\n${removedItems
        .map((it) => `- ${it.quantity}x ${it.title} (No cobrado)`)
        .join('\n')}`
    : '';

  const total = Number(order.total ?? order.totalUSD ?? 0).toFixed(2);

  return getWhatsAppUrl(
    'order_update',
    {
      orderId: order.id,
      revisionLine,
      name: customerName,
      statusLabel,
      deliveryMethod,
      paymentMethod: formatPaymentLabel(order.payment_method),
      reasonSection,
      items: itemsText,
      removedSection,
      total,
    },
    customerPhone
  );
}

// ─── Utilidad ─────────────────────────────────────────────────────────────────

/**
 * Abre de forma segura el canal de WhatsApp en una nueva pestaña del navegador.
 */
export function openWhatsApp(url: string): void {
  if (url && url !== '#') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
