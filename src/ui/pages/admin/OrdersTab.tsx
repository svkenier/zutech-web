import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import InputAdornment from '@mui/material/InputAdornment';
import SearchIcon from '@mui/icons-material/Search';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Divider from '@mui/material/Divider';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import FormControl from '@mui/material/FormControl';
import InputLabel from '@mui/material/InputLabel';
import Select from '@mui/material/Select';
import MenuItem from '@mui/material/MenuItem';
import Alert from '@mui/material/Alert';
import Chip from '@mui/material/Chip';
import LockIcon from '@mui/icons-material/Lock';
import ReceiptIcon from '@mui/icons-material/Receipt';
import UndoIcon from '@mui/icons-material/Undo';
import CheckIcon from '@mui/icons-material/Check';
import WhatsAppIcon from '@mui/icons-material/WhatsApp';

import { get, put, post, formatApiError, clearEtagCache } from '@core/api/client';
import { useAuth } from '@ui/context/AuthContext';
import { ROLE_HIERARCHY } from '@core/types/user';
import OrderEditModal, { type EditableOrder } from '@ui/components/OrderEditModal';
import AdminEmptyState from '@ui/components/AdminEmptyState';
import InvoiceModal from '@ui/components/InvoiceModal';
import {
  getOrderUpdateWhatsAppUrl,
  normalizeWhatsAppPhone,
  openWhatsApp,
} from '@ui/utils/whatsapp';

import type { AdminOrderRecord, BoxSummary, OrderDateFilter, OrderEditSubmitPayload } from './orders/orderTypes';
import { useOrderFilters } from '@ui/hooks/useOrderFilters';
import { useOptimisticApproval } from '@ui/hooks/useOptimisticApproval';
import OrderCardItem from './orders/OrderCardItem';
import DailyCloseDialog from './orders/DailyCloseDialog';

interface OrdersTabProps {
  showToast: (m: string, s?: 'success' | 'error') => void;
}

export default function OrdersTab({ showToast }: OrdersTabProps) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const canManageOrders = Boolean(user && ROLE_HIERARCHY[user.role] >= ROLE_HIERARCHY['encargado']);
  const [editOrder, setEditOrder] = useState<EditableOrder | null>(null);
  const [approveOrder, setApproveOrder] = useState<AdminOrderRecord | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [discardOrder, setDiscardOrder] = useState<AdminOrderRecord | null>(null);
  const [revertOrder, setRevertOrder] = useState<AdminOrderRecord | null>(null);
  const [invoiceOrder, setInvoiceOrder] = useState<AdminOrderRecord | null>(null);
  const [viewOrder, setViewOrder] = useState<AdminOrderRecord | null>(null);
  const [postSaveOrder, setPostSaveOrder] = useState<AdminOrderRecord | null>(null);
  const [closeModalOpen, setCloseModalOpen] = useState(false);

  const { data, isLoading } = useQuery<{ records: AdminOrderRecord[] }>({
    queryKey: ['admin-orders'],
    queryFn: () => get('/admin/orders?t=' + Date.now()),
    staleTime: 5000,
  });

  const orders = useMemo(() => data?.records || [], [data?.records]);

  const updateMutation = useMutation<
    { success?: boolean; order?: AdminOrderRecord },
    unknown,
    { id: string; action: string; updates?: OrderEditSubmitPayload; payment_method?: string }
  >({
    mutationFn: (args) => put<{ success?: boolean; order?: AdminOrderRecord }>('/admin/orders', args),
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({ queryKey: ['admin-orders'] });
      if (variables.action === 'edit' && (variables.updates?.out_of_stock_ids?.length ?? 0) > 0) {
        clearEtagCache('products');
        void qc.invalidateQueries({ queryKey: ['products-index'] });
      }
    },
    onError: (err) => {
      showToast(formatApiError(err, 'Error actualizando orden'), 'error');
    },
  });

  const { pendingApproval, triggerApproval, handleUndoApprove } = useOptimisticApproval({
    onCommit: (orderId, method) => {
      updateMutation.mutate({ id: orderId, action: 'aprobar', payment_method: method });
    },
    showToast,
  });

  const {
    filter,
    setFilter,
    filterDelivery,
    setFilterDelivery,
    filterDate,
    setFilterDate,
    searchQuery,
    setSearchQuery,
    visibleOrders,
  } = useOrderFilters(orders, pendingApproval);

  const openApproveModal = (order: AdminOrderRecord) => {
    const deliveryRaw = order.delivery_type || order.delivery?.method || 'pickup';
    const savedMethod = order.payment_method || '';
    const initialMethod = deliveryRaw === 'delivery' && savedMethod === 'efectivo' ? '' : savedMethod;
    setApproveOrder(order);
    setPaymentMethod(initialMethod);
  };

  const handleConfirmApprove = () => {
    if (!paymentMethod) {
      showToast('Debe seleccionar un método de pago', 'error');
      return;
    }
    if (!approveOrder) return;
    const orderId = approveOrder.id;
    const method = paymentMethod;
    setApproveOrder(null);
    setPaymentMethod('');
    triggerApproval(orderId, method);
  };

  const handleConfirmRevert = () => {
    if (revertOrder) {
      updateMutation.mutate({ id: revertOrder.id, action: 'revertir' }, {
        onSuccess: () => {
          showToast('Pedido devuelto a pendientes');
          setRevertOrder(null);
        },
      });
    }
  };

  const handleConfirmDiscard = () => {
    if (discardOrder) {
      const discardedId = discardOrder.id;
      updateMutation.mutate({ id: discardedId, action: 'descartar' }, {
        onSuccess: () => {
          showToast('Pedido descartado');
          setDiscardOrder(null);
          if (postSaveOrder?.id === discardedId) setPostSaveOrder(null);
        },
      });
    }
  };

  const handleSaveEdit = (id: string, payload: OrderEditSubmitPayload) => {
    updateMutation.mutate({ id, action: 'edit', updates: payload }, {
      onSuccess: (res) => {
        setEditOrder(null);
        if (res?.order) {
          setPostSaveOrder(res.order);
        }
        const oosCount = payload.out_of_stock_ids.length;
        showToast(
          oosCount > 0
            ? `Pedido actualizado (${oosCount} producto${oosCount > 1 ? 's' : ''} marcado${oosCount > 1 ? 's' : ''} como agotado${oosCount > 1 ? 's' : ''})`
            : 'Pedido actualizado'
        );
      },
    });
  };

  const openBoxOrders = useMemo(() => orders.filter((o) => o.status === 'approved'), [orders]);
  const boxSummary = useMemo<BoxSummary>(() => {
    return openBoxOrders.reduce<BoxSummary>(
      (acc, o) => {
        acc.total += o.totalUSD;
        acc.count += 1;
        if (o.payment_method) {
          acc[o.payment_method] = (acc[o.payment_method] || 0) + o.totalUSD;
        }
        return acc;
      },
      { total: 0, count: 0, pago_movil: 0, transferencia: 0, zelle: 0, binance: 0, efectivo: 0 }
    );
  }, [openBoxOrders]);

  const closeMutation = useMutation({
    mutationFn: () => post('/admin/orders/close', {}),
    onSuccess: () => {
      showToast('Caja cerrada exitosamente', 'success');
      setCloseModalOpen(false);
      void qc.invalidateQueries({ queryKey: ['admin-orders'] });
      void qc.invalidateQueries({ queryKey: ['admin-closures'] });
    },
    onError: (err) => showToast(formatApiError(err, 'Error al cerrar caja'), 'error'),
  });

  const isMutating = updateMutation.isPending || closeMutation.isPending;

  return (
    <Box>
      {/* Live box summary banner */}
      <Box mb={3} p={2.5} border="1px solid" borderColor="divider" borderRadius={2} bgcolor="background.paper" boxShadow={1}>
        <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
          <Typography variant="subtitle2" fontWeight={600} color="text.secondary" fontSize="0.75rem" textTransform="uppercase">
            ESTADO DE CAJA ABIERTA (EN VIVO)
          </Typography>
          {canManageOrders && (
            <Button variant="contained" color="primary" startIcon={<LockIcon />} size="small" onClick={() => setCloseModalOpen(true)} disabled={isLoading || isMutating}>
              Realizar Cierre de Caja
            </Button>
          )}
        </Box>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={3} mt={1} alignItems="center" justifyContent="space-between">
          <Box>
            <Typography variant="h4" fontWeight={800} color="text.primary" fontSize="1.75rem">
              ${boxSummary.total.toFixed(2)}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Total acumulado de {boxSummary.count} órdenes aprobadas hoy
            </Typography>
          </Box>
          <Stack direction="row" spacing={2} sx={{ overflowX: 'auto', pb: { xs: 1, md: 0 } }}>
            <Box textAlign="center" px={2} borderRight="1px solid" borderColor="divider">
              <Typography variant="caption" display="block" color="text.secondary" fontSize="0.75rem">Pago Móvil</Typography>
              <Typography variant="subtitle1" fontWeight={700} color="text.primary" fontSize="0.95rem">${boxSummary.pago_movil.toFixed(2)}</Typography>
            </Box>
            <Box textAlign="center" px={2} borderRight="1px solid" borderColor="divider">
              <Typography variant="caption" display="block" color="text.secondary" fontSize="0.75rem">Transferencia</Typography>
              <Typography variant="subtitle1" fontWeight={700} color="text.primary" fontSize="0.95rem">${boxSummary.transferencia.toFixed(2)}</Typography>
            </Box>
            <Box textAlign="center" px={2} borderRight="1px solid" borderColor="divider">
              <Typography variant="caption" display="block" color="text.secondary" fontSize="0.75rem">Zelle</Typography>
              <Typography variant="subtitle1" fontWeight={700} color="text.primary" fontSize="0.95rem">${boxSummary.zelle.toFixed(2)}</Typography>
            </Box>
            <Box textAlign="center" px={2} borderRight="1px solid" borderColor="divider">
              <Typography variant="caption" display="block" color="text.secondary" fontSize="0.75rem">Binance Pay</Typography>
              <Typography variant="subtitle1" fontWeight={700} color="text.primary" fontSize="0.95rem">${boxSummary.binance.toFixed(2)}</Typography>
            </Box>
            <Box textAlign="center" px={2}>
              <Typography variant="caption" display="block" color="text.secondary" fontSize="0.75rem">Efectivo ($)</Typography>
              <Typography variant="subtitle1" fontWeight={700} color="text.primary" fontSize="0.95rem">${boxSummary.efectivo.toFixed(2)}</Typography>
            </Box>
          </Stack>
        </Stack>
      </Box>

      {/* Filters row */}
      <Stack spacing={2} sx={{ mb: 3 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems="center">
          <TextField
            size="small"
            placeholder="Buscar orden, cliente..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            sx={{ flexGrow: 1, width: { xs: '100%', md: 'auto' } }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
          />
          <FormControl size="small" sx={{ minWidth: 150, width: { xs: '100%', md: 'auto' } }}>
            <Select
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value as OrderDateFilter)}
              displayEmpty
            >
              <MenuItem value="today">Hoy</MenuItem>
              <MenuItem value="last_7_days">Últimos 7 días</MenuItem>
              <MenuItem value="all">Todas las fechas</MenuItem>
            </Select>
          </FormControl>
        </Stack>

        <Stack direction="row" spacing={2} alignItems="center" sx={{ overflowX: 'auto', pb: 1, '&::-webkit-scrollbar': { display: 'none' } }}>
          <Stack direction="row" spacing={1}>
            <Chip label="Todos" clickable variant={filter === 'all' ? 'filled' : 'outlined'} color={filter === 'all' ? 'primary' : 'default'} onClick={() => setFilter('all')} disabled={isMutating} />
            <Chip label="Pendientes" clickable variant={filter === 'pending' ? 'filled' : 'outlined'} color={filter === 'pending' ? 'warning' : 'default'} onClick={() => setFilter('pending')} disabled={isMutating} />
            <Chip label="Aprobados" clickable variant={filter === 'approved' ? 'filled' : 'outlined'} color={filter === 'approved' ? 'success' : 'default'} onClick={() => setFilter('approved')} disabled={isMutating} />
          </Stack>
          <Divider orientation="vertical" flexItem sx={{ my: 0.5 }} />
          <Stack direction="row" spacing={1}>
            <Chip label="Todas entregas" clickable variant={filterDelivery === 'all' ? 'filled' : 'outlined'} color={filterDelivery === 'all' ? 'primary' : 'default'} onClick={() => setFilterDelivery('all')} />
            <Chip label="Delivery" clickable variant={filterDelivery === 'delivery' ? 'filled' : 'outlined'} color={filterDelivery === 'delivery' ? 'primary' : 'default'} onClick={() => setFilterDelivery('delivery')} />
            <Chip label="Pick up" clickable variant={filterDelivery === 'pickup' ? 'filled' : 'outlined'} color={filterDelivery === 'pickup' ? 'primary' : 'default'} onClick={() => setFilterDelivery('pickup')} />
          </Stack>
        </Stack>
      </Stack>

      {/* Optimistic Approval Banner */}
      {pendingApproval && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3, p: 2, bgcolor: 'warning.light', color: 'warning.contrastText', borderRadius: 1 }}>
          <Typography fontWeight={700}>Aprobación en progreso para la orden {pendingApproval}</Typography>
          <Button variant="contained" color="inherit" size="small" startIcon={<UndoIcon />} onClick={handleUndoApprove} sx={{ color: 'black' }} disabled={isMutating}>
            Deshacer
          </Button>
        </Box>
      )}

      {/* Banner de acceso rápido post-guardado */}
      {postSaveOrder && (
        <Alert
          severity="success"
          variant="outlined"
          onClose={() => setPostSaveOrder(null)}
          sx={{ mb: 2, alignItems: 'center' }}
          action={
            <Stack direction="row" spacing={1} flexWrap="wrap">
              <Button
                size="small"
                variant="contained"
                color="success"
                startIcon={<WhatsAppIcon fontSize="small" />}
                disabled={!normalizeWhatsAppPhone(postSaveOrder.client?.phone || postSaveOrder.customer_phone || '')}
                onClick={() => openWhatsApp(getOrderUpdateWhatsAppUrl(postSaveOrder))}
              >
                Reenviar por WhatsApp
              </Button>
              <Button
                size="small"
                variant="outlined"
                color="primary"
                startIcon={<ReceiptIcon fontSize="small" />}
                onClick={() => setInvoiceOrder(postSaveOrder)}
              >
                Ver Comprobante
              </Button>
            </Stack>
          }
        >
          Pedido <strong>{postSaveOrder.id}</strong> guardado (Rev. #{postSaveOrder.revision ?? 2}). Total actualizado:{' '}
          <strong>${postSaveOrder.totalUSD.toFixed(2)}</strong>
        </Alert>
      )}

      {/* Orders List / Empty State */}
      {isLoading ? (
        <Box display="flex" justifyContent="center" p={4}><CircularProgress /></Box>
      ) : visibleOrders.length === 0 ? (
        <AdminEmptyState
          iconType="inventory"
          title={`No hay pedidos ${filter === 'pending' ? 'pendientes' : filter === 'approved' ? 'aprobados' : 'activos'}`}
          subtitle="Los pedidos aparecerán aquí."
        />
      ) : (
        <Stack spacing={2}>
          {visibleOrders.map((order) => (
            <OrderCardItem
              key={order.id}
              order={order}
              filter={filter}
              pendingApproval={pendingApproval}
              isMutating={isMutating}
              canManageOrders={canManageOrders}
              onApprove={(o) => openApproveModal(o)}
              onEdit={(o) => setEditOrder(o)}
              onDiscard={(o) => setDiscardOrder(o)}
              onInvoice={(o) => setInvoiceOrder(o)}
              onRevert={(o) => setRevertOrder(o)}
              onUndoApprove={handleUndoApprove}
              onViewDetail={(o) => setViewOrder(o)}
            />
          ))}
        </Stack>
      )}

      {/* Approve Modal */}
      <Dialog open={!!approveOrder} onClose={() => !isMutating && setApproveOrder(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Aprobar Pedido {approveOrder?.id}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" mb={2}>
            Confirma o ajusta el método de pago utilizado por el cliente antes de aprobar el pedido.
          </Typography>
          <FormControl fullWidth variant="outlined" size="small">
            <InputLabel id="approve-payment-method-label" shrink>
              Método de Pago
            </InputLabel>
            <Select
              labelId="approve-payment-method-label"
              value={paymentMethod}
              displayEmpty
              onChange={(e) => setPaymentMethod(e.target.value)}
              label="Método de Pago"
            >
              {!paymentMethod && (
                <MenuItem value="" disabled>
                  <em>Selecciona un método de pago</em>
                </MenuItem>
              )}
              <MenuItem value="pago_movil">Pago Móvil</MenuItem>
              <MenuItem value="transferencia">Transferencia Bancaria</MenuItem>
              <MenuItem value="zelle">Zelle</MenuItem>
              <MenuItem value="binance">Binance Pay</MenuItem>
              {(approveOrder?.delivery_type || approveOrder?.delivery?.method || 'pickup') === 'pickup' && (
                <MenuItem value="efectivo">Dólares en Efectivo</MenuItem>
              )}
            </Select>
          </FormControl>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setApproveOrder(null)} disabled={isMutating}>Cancelar</Button>
          <Button onClick={handleConfirmApprove} variant="contained" color="success" disabled={isMutating || !paymentMethod}>
            {isMutating ? <CircularProgress size={24} color="inherit" /> : 'Confirmar'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Revert Modal */}
      <Dialog open={!!revertOrder} onClose={() => !isMutating && setRevertOrder(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Revertir Pedido</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            ¿Estás seguro de que deseas devolver el pedido <strong>{revertOrder?.id}</strong> a pendientes?
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRevertOrder(null)} disabled={isMutating}>Cancelar</Button>
          <Button onClick={handleConfirmRevert} variant="contained" color="warning" disabled={isMutating}>
            {isMutating ? <CircularProgress size={24} /> : 'Revertir'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Discard Modal */}
      <Dialog open={!!discardOrder} onClose={() => !isMutating && setDiscardOrder(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Descartar Pedido</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="error.main">
            ¿Estás seguro de que deseas eliminar permanentemente el pedido <strong>{discardOrder?.id}</strong>? Esta acción no se puede deshacer.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDiscardOrder(null)} disabled={isMutating}>Cancelar</Button>
          <Button onClick={handleConfirmDiscard} variant="contained" color="error" disabled={isMutating}>
            {isMutating ? <CircularProgress size={24} color="inherit" /> : 'Descartar'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Order Edit Modal */}
      <OrderEditModal
        open={!!editOrder}
        order={editOrder}
        isSaving={updateMutation.isPending}
        onClose={() => setEditOrder(null)}
        onSave={handleSaveEdit}
        onDiscardOrder={(id) => {
          const target = orders.find((o) => o.id === id);
          setEditOrder(null);
          if (target) setDiscardOrder(target);
        }}
      />

      {/* Detail Modal */}
      <Dialog open={!!viewOrder} onClose={() => setViewOrder(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 800 }}>
          Detalle del Pedido {viewOrder?.id}
          {viewOrder?.payment_method && (
            <Chip label={viewOrder.payment_method.replace('_', ' ').toUpperCase()} size="small" variant="outlined" color="primary" sx={{ ml: 2, verticalAlign: 'middle' }} />
          )}
          {(viewOrder?.revision ?? 1) > 1 && (
            <Chip label={`Rev. #${viewOrder?.revision}`} size="small" variant="outlined" color="info" sx={{ ml: 1, verticalAlign: 'middle' }} />
          )}
        </DialogTitle>
        <DialogContent dividers>
          <Typography variant="subtitle2" fontWeight={700} mb={1}>Datos del Cliente</Typography>
          <Typography variant="body2" mb={0.5}><strong>Nombre:</strong> {viewOrder?.client?.name}</Typography>
          <Typography variant="body2" mb={0.5}><strong>Teléfono:</strong> {viewOrder?.client?.phone}</Typography>
          <Typography variant="body2" mb={viewOrder?.edit_reason ? 0.5 : 2}><strong>Entrega:</strong> {(viewOrder?.delivery_type || viewOrder?.delivery?.method) === 'pickup' ? 'Pick up' : 'Delivery (se coordina por WhatsApp)'}</Typography>
          {viewOrder?.edit_reason && (
            <Typography variant="body2" color="text.secondary" mb={2}>
              <strong>Motivo de ajuste:</strong> {viewOrder.edit_reason}
            </Typography>
          )}
          
          <Typography variant="subtitle2" fontWeight={700} mb={1}>
            Productos facturados ({viewOrder?.items?.length || 0})
          </Typography>
          <Box bgcolor="background.default" p={1.5} borderRadius={1} border="1px solid" borderColor="divider">
            {viewOrder?.items?.map((it, idx) => (
              <Box key={idx} display="flex" justifyContent="space-between" mb={1} borderBottom={idx < (viewOrder?.items?.length || 0) - 1 ? '1px solid' : 'none'} borderColor="divider" pb={idx < (viewOrder?.items?.length || 0) - 1 ? 1 : 0}>
                <Typography variant="body2">{it.quantity}x {it.title}</Typography>
                <Typography variant="body2" fontWeight={600}>${(it.price * it.quantity).toFixed(2)}</Typography>
              </Box>
            ))}
            <Box display="flex" justifyContent="space-between" mt={2} pt={1} borderTop="2px solid" borderColor="divider">
              <Typography variant="subtitle1" fontWeight={800}>TOTAL</Typography>
              <Typography variant="subtitle1" fontWeight={800} color="primary.main">${viewOrder?.totalUSD?.toFixed(2)}</Typography>
            </Box>
          </Box>

          {(viewOrder?.removed_items?.length ?? 0) > 0 && (
            <Box
              mt={2}
              p={1.5}
              borderRadius={1}
              border="1px dashed"
              borderColor="warning.main"
              bgcolor="action.hover"
            >
              <Typography variant="subtitle2" fontWeight={700} color="warning.dark" mb={0.25}>
                Retirados del pedido — No facturados
              </Typography>
              <Typography variant="caption" color="text.secondary" display="block" mb={1}>
                No suman al total.{viewOrder?.edit_reason ? ` Motivo: ${viewOrder.edit_reason}.` : ''}
              </Typography>
              <Stack spacing={0.5}>
                {viewOrder?.removed_items?.map((rit, idx) => (
                  <Box key={idx} display="flex" justifyContent="space-between" alignItems="center" gap={1}>
                    <Typography variant="body2" color="text.secondary" sx={{ textDecoration: 'line-through' }}>
                      {rit.quantity}x {rit.title}
                    </Typography>
                    <Typography variant="caption" fontWeight={600} color="text.disabled">
                      No cobrado
                    </Typography>
                  </Box>
                ))}
              </Stack>
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
          <Button onClick={() => setViewOrder(null)}>Cerrar</Button>
          {viewOrder &&
            Boolean(normalizeWhatsAppPhone(viewOrder.client?.phone || viewOrder.customer_phone || '')) && (
              <Button
                variant="outlined"
                color="success"
                startIcon={<WhatsAppIcon />}
                onClick={() => openWhatsApp(getOrderUpdateWhatsAppUrl(viewOrder))}
              >
                Reenviar por WhatsApp
              </Button>
            )}
          {viewOrder && (viewOrder.status === 'approved' || (viewOrder.revision ?? 1) > 1) && (
            <Button
              variant="outlined"
              color="primary"
              startIcon={<ReceiptIcon />}
              onClick={() => {
                const target = viewOrder;
                setViewOrder(null);
                setInvoiceOrder(target);
              }}
            >
              Ver Comprobante
            </Button>
          )}
          {canManageOrders && viewOrder?.status === 'pending' && pendingApproval !== viewOrder?.id && (
            <Button
              variant="contained"
              color="success"
              onClick={() => {
                const target = viewOrder;
                setViewOrder(null);
                openApproveModal(target);
              }}
              startIcon={<CheckIcon />}
              disabled={isMutating}
            >
              Aprobar
            </Button>
          )}
        </DialogActions>
      </Dialog>

      {/* Invoice Modal */}
      <InvoiceModal
        open={!!invoiceOrder}
        order={invoiceOrder}
        onClose={() => setInvoiceOrder(null)}
      />

      {/* Daily Close Dialog */}
      <DailyCloseDialog
        open={closeModalOpen}
        onClose={() => setCloseModalOpen(false)}
        onConfirm={() => closeMutation.mutate()}
        isMutating={isMutating}
        approvedCount={openBoxOrders.length}
        boxSummary={boxSummary}
      />
    </Box>
  );
}
