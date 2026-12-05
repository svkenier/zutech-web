import { useMemo } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Divider from '@mui/material/Divider';
import Chip from '@mui/material/Chip';
import PrintIcon from '@mui/icons-material/Print';
import CloseIcon from '@mui/icons-material/Close';
import WhatsAppIcon from '@mui/icons-material/WhatsApp';
import { useQuery } from '@tanstack/react-query';
import { get } from '@core/api/client';
import {
  getOrderUpdateWhatsAppUrl,
  normalizeWhatsAppPhone,
  openWhatsApp,
  type OrderSummaryItemInput,
} from '@ui/utils/whatsapp';

interface InvoiceModalProps {
  open: boolean;
  order: any;
  onClose: () => void;
}

function parseOrderItemsField(raw: unknown): OrderSummaryItemInput[] {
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

export default function InvoiceModal({ open, order, onClose }: InvoiceModalProps) {
  const { data: settingsData } = useQuery<any>({
    queryKey: ['settings'],
    queryFn: () => get('/settings'),
  });
  const settings = settingsData || {};

  const rawItems = order?.items;
  const rawRemovedItems = order?.removed_items;

  const itemsList = useMemo(() => parseOrderItemsField(rawItems), [rawItems]);
  const removedItemsList = useMemo(() => parseOrderItemsField(rawRemovedItems), [rawRemovedItems]);

  if (!order) return null;

  const handlePrint = () => {
    window.print();
  };

  const getPaymentMethodLabel = (method: string | null | undefined) => {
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
        return method || (order.status === 'pending' ? 'Por confirmar' : 'N/D');
    }
  };

  const isPending = order.status === 'pending';
  const isClosed = order.closure_id !== null && order.closure_id !== undefined;
  const revision = Number(order.revision ?? 1);
  const customerPhone = String(order.customer_phone || order.client?.phone || '');
  const hasValidWhatsAppPhone = Boolean(normalizeWhatsAppPhone(customerPhone));
  const createdDate = order.created_at ? new Date(order.created_at) : null;
  const formattedDate = createdDate && !Number.isNaN(createdDate.getTime())
    ? createdDate.toLocaleDateString('es-VE')
    : 'N/D';
  const formattedTime = createdDate && !Number.isNaN(createdDate.getTime())
    ? createdDate.toLocaleTimeString('es-VE')
    : 'N/D';

  const handleResendWhatsApp = () => {
    openWhatsApp(getOrderUpdateWhatsAppUrl(order));
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <Box
        className="no-print"
        sx={{
          display: 'flex',
          justifyContent: 'flex-end',
          p: 2,
          gap: 1.5,
          flexWrap: 'wrap',
          '@media print': { display: 'none' },
        }}
      >
        <Button
          startIcon={<WhatsAppIcon />}
          variant="contained"
          color="success"
          disabled={!hasValidWhatsAppPhone}
          onClick={handleResendWhatsApp}
        >
          Reenviar por WhatsApp
        </Button>
        <Button startIcon={<PrintIcon />} variant="contained" onClick={handlePrint}>
          Imprimir / Guardar PDF
        </Button>
        <Button startIcon={<CloseIcon />} variant="outlined" color="inherit" onClick={onClose}>
          Cerrar
        </Button>
      </Box>

      <DialogContent id="invoice-print-root" sx={{ p: 4, bgcolor: 'white', color: 'black' }}>
        {/* CSS para impresión */}
        <style
          dangerouslySetInnerHTML={{
            __html: `
          @media print {
            body * {
              visibility: hidden;
            }
            #invoice-print-root, #invoice-print-root * {
              visibility: visible;
            }
            #invoice-print-root {
              position: absolute;
              left: 0;
              top: 0;
              width: 100%;
              padding: 0;
            }
            @page {
              margin: 1.5cm;
              size: A4 portrait;
            }
            .no-print {
              display: none !important;
            }
          }
        `,
          }}
        />

        <Box className="invoice-header" sx={{ mb: 4 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={2} flexWrap="wrap">
            <Box>
              <Typography fontWeight="bold" variant="h6">
                {settings?.store_name || 'ZuTech Store'}
              </Typography>
              <Typography color="#555" variant="body2">
                {settings?.rif ? `RIF: ${settings.rif}` : 'RIF: J-00000000-0'}
              </Typography>
              {settings?.address && (
                <Typography color="#555" variant="body2">
                  {settings.address}
                </Typography>
              )}
              {settings?.phone && (
                <Typography color="#555" variant="body2">
                  Teléfono: {settings.phone}
                </Typography>
              )}
            </Box>
            <Box textAlign={{ xs: 'left', sm: 'right' }}>
              <Typography variant="h6" fontWeight="bold">
                {isPending ? 'COMPROBANTE DE PEDIDO' : 'FACTURA / NOTA DE ENTREGA'}
              </Typography>
              <Stack
                direction="row"
                spacing={1}
                alignItems="center"
                justifyContent={{ xs: 'flex-start', sm: 'flex-end' }}
                sx={{ mt: 0.25 }}
              >
                <Typography variant="body1" fontWeight={600}>
                  N°: {order.id}
                </Typography>
                {revision > 1 && (
                  <Chip
                    label={`Rev. #${revision}`}
                    size="small"
                    variant="outlined"
                    sx={{ borderColor: '#1976d2', color: '#1976d2', height: 22 }}
                  />
                )}
              </Stack>
              {isPending && (
                <Typography variant="caption" sx={{ color: '#b45309', fontWeight: 700, display: 'block' }}>
                  Pendiente por aprobación
                </Typography>
              )}
              <Typography variant="body2">Fecha: {formattedDate}</Typography>
              <Typography variant="body2">Hora: {formattedTime}</Typography>
            </Box>
          </Stack>
        </Box>

        <Divider sx={{ my: 2, borderColor: '#e0e0e0' }} />

        <Box sx={{ mb: 4 }}>
          <Typography variant="subtitle1" fontWeight="bold">
            Datos del Cliente:
          </Typography>
          <Typography variant="body2">Nombre: {order.customer_name || order.client?.name}</Typography>
          <Typography variant="body2">Teléfono: {customerPhone}</Typography>
          <Typography variant="body2">
            Entrega:{' '}
            {(order.delivery_type || order.delivery?.method) === 'pickup'
              ? 'Pick up (Retiro en tienda)'
              : 'Delivery (se coordina por WhatsApp)'}
          </Typography>
          <Typography variant="body2" fontWeight="bold" sx={{ mt: 1 }}>
            Método de Pago: {getPaymentMethodLabel(order.payment_method)}
          </Typography>
          {order.edit_reason && (
            <Typography variant="body2" sx={{ mt: 0.75, color: '#374151' }}>
              <strong>Motivo del ajuste:</strong> {order.edit_reason}
            </Typography>
          )}
          {!isClosed && (
            <Typography variant="caption" color="#666" className="no-print" display="block" sx={{ mt: 0.5 }}>
              * Esta orden aún no forma parte de un cierre de caja.
            </Typography>
          )}
        </Box>

        {/* Lista principal: únicamente productos activos que sí se facturan */}
        <Box className="invoice-table" sx={{ mb: 3 }}>
          <Box sx={{ display: 'flex', borderBottom: '2px solid black', pb: 1, mb: 1, fontWeight: 'bold' }}>
            <Box sx={{ flex: 1 }}>Ítem facturado</Box>
            <Box sx={{ width: 70, textAlign: 'center' }}>Cant</Box>
            <Box sx={{ width: 95, textAlign: 'right' }}>P. Unit</Box>
            <Box sx={{ width: 95, textAlign: 'right' }}>Subtotal</Box>
          </Box>

          {itemsList.length === 0 && (
            <Box sx={{ py: 2, textAlign: 'center' }}>
              <Typography variant="body2" color="#666">
                No hay ítems registrados en esta orden
              </Typography>
            </Box>
          )}
          {itemsList.map((it, idx) => (
            <Box key={idx} sx={{ display: 'flex', borderBottom: '1px solid #ddd', py: 1, pageBreakInside: 'avoid' }}>
              <Box sx={{ flex: 1 }}>
                <Typography variant="body2">{it.title}</Typography>
              </Box>
              <Box sx={{ width: 70, textAlign: 'center' }}>
                <Typography variant="body2">{it.quantity}</Typography>
              </Box>
              <Box sx={{ width: 95, textAlign: 'right' }}>
                <Typography variant="body2">${(Number(it.price) || 0).toFixed(2)}</Typography>
              </Box>
              <Box sx={{ width: 95, textAlign: 'right' }}>
                <Typography variant="body2">
                  ${((Number(it.price) || 0) * (Number(it.quantity) || 1)).toFixed(2)}
                </Typography>
              </Box>
            </Box>
          ))}

          <Box sx={{ display: 'flex', justifyContent: 'flex-end', pt: 2 }}>
            <Box
              sx={{
                width: 210,
                display: 'flex',
                justifyContent: 'space-between',
                fontWeight: 'bold',
                fontSize: '1.2rem',
              }}
            >
              <Typography fontWeight="bold">TOTAL:</Typography>
              <Typography fontWeight="bold">${Number(order.total ?? order.totalUSD ?? 0).toFixed(2)}</Typography>
            </Box>
          </Box>
        </Box>

        {/* Bloque separado únicamente cuando hubo ítems retirados en la edición */}
        {removedItemsList.length > 0 && (
          <Box
            sx={{
              mt: 3,
              p: 2,
              borderRadius: 1,
              border: '1px dashed #bdbdbd',
              bgcolor: '#fafafa',
              pageBreakInside: 'avoid',
            }}
          >
            <Typography variant="subtitle2" fontWeight={700} sx={{ color: '#424242', mb: 0.25 }}>
              Retirados del pedido — No facturados
            </Typography>
            <Typography variant="caption" sx={{ color: '#616161', display: 'block', mb: 1 }}>
              Estos artículos fueron removidos durante la actualización del pedido y no suman al total.
              {order.edit_reason ? ` Motivo: ${order.edit_reason}.` : ''}
            </Typography>
            <Stack spacing={0.5}>
              {removedItemsList.map((rit, idx) => (
                <Box
                  key={idx}
                  sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 1,
                  }}
                >
                  <Typography variant="body2" sx={{ color: '#616161', textDecoration: 'line-through' }}>
                    {rit.quantity}x {rit.title}
                  </Typography>
                  <Typography variant="caption" fontWeight={600} sx={{ color: '#757575', flexShrink: 0 }}>
                    No cobrado
                  </Typography>
                </Box>
              ))}
            </Stack>
          </Box>
        )}

        <Box sx={{ textAlign: 'center', mt: 7, color: '#666' }}>
          <Typography variant="body2">Gracias por su compra en ZuTech Store.</Typography>
          <Typography variant="caption">Este documento no es una factura fiscal válida.</Typography>
        </Box>
      </DialogContent>
    </Dialog>
  );
}
