import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import InputLabel from '@mui/material/InputLabel';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import AddShoppingCartIcon from '@mui/icons-material/AddShoppingCart';
import DeleteIcon from '@mui/icons-material/Delete';
import InventoryIcon from '@mui/icons-material/Inventory';
import RemoveIcon from '@mui/icons-material/Remove';
import UndoIcon from '@mui/icons-material/Undo';
import { get } from '@core/api/client';
import type { BaseRecord, PaginatedRecords } from '@core/types/record';
import { round2 } from '@core/utils/math';
import type {
  EditableOrder,
  OrderEditSubmitPayload,
  OrderItem,
} from '@ui/pages/admin/orders/orderTypes';

export type { EditableOrder, OrderItem };

const EDIT_REASON_OPTIONS = [
  'Producto agotado / sin disponibilidad',
  'A petición del cliente',
  'Ajuste de cantidad o cambio de producto',
  'Corrección del pedido inicial',
] as const;

interface CatalogOption {
  id: string;
  sku?: string;
  title: string;
  brand: string;
  price: number;
  image: string;
}

interface CatalogIndexView {
  availableOptions: CatalogOption[];
  imageMap: Record<string, string>;
}

interface ProductThumbProps {
  src?: string;
  title: string;
  size?: number;
}

/** Miniatura cuadrada con respaldo temático si falta imagen o falla la carga. */
function ProductThumb({ src, title, size = 40 }: ProductThumbProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src && failedSrc !== src);

  return (
    <Box
      sx={{
        position: 'relative',
        width: size,
        height: size,
        minWidth: size,
        flexShrink: 0,
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: 'action.hover',
        border: '1px solid',
        borderColor: 'divider',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {showImage ? (
        <Box
          component="img"
          src={src}
          alt={title ? `Miniatura de ${title}` : 'Miniatura'}
          loading="lazy"
          onError={() => setFailedSrc(src ?? null)}
          sx={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      ) : (
        <InventoryIcon
          sx={{
            color: 'text.disabled',
            fontSize: Math.round(size * 0.52),
          }}
        />
      )}
    </Box>
  );
}

interface OrderEditModalProps {
  open: boolean;
  order: EditableOrder | null;
  isSaving?: boolean;
  onClose: () => void;
  onSave: (id: string, payload: OrderEditSubmitPayload) => void;
  onDiscardOrder?: (id: string) => void;
}

function mergeOrderItem(list: OrderItem[], incoming: OrderItem): OrderItem[] {
  const existingIdx = list.findIndex((i) => i.id === incoming.id);
  if (existingIdx === -1) {
    return [...list, incoming];
  }
  return list.map((item, idx) =>
    idx === existingIdx
      ? { ...item, quantity: Math.min(999, item.quantity + incoming.quantity) }
      : item
  );
}

interface OrderEditContentProps {
  order: EditableOrder;
  isSaving: boolean;
  onClose: () => void;
  onSave: (id: string, payload: OrderEditSubmitPayload) => void;
  onDiscardOrder?: (id: string) => void;
}

function OrderEditModalContent({
  order,
  isSaving,
  onClose,
  onSave,
  onDiscardOrder,
}: OrderEditContentProps) {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));

  const [items, setItems] = useState<OrderItem[]>(() =>
    order.items.map((i) => ({ ...i }))
  );
  const [outOfStockIds, setOutOfStockIds] = useState<string[]>([]);
  const [addValue, setAddValue] = useState<CatalogOption | null>(null);
  const [editReason, setEditReason] = useState<string>(order.edit_reason ?? '');

  const { data: catalogData, isLoading: catalogLoading } = useQuery<
    PaginatedRecords,
    Error,
    CatalogIndexView
  >({
    queryKey: ['products-index'],
    queryFn: async () => {
      const res = await get<BaseRecord[] | { records: BaseRecord[] }>(
        `/public/products?t=${Date.now()}`
      );
      const records = Array.isArray(res) ? res : (res?.records ?? []);
      return {
        records,
        page: 1,
        limit: records.length,
        total: records.length,
      } as PaginatedRecords;
    },
    select: (data) => {
      const records = Array.isArray(data) ? (data as unknown as BaseRecord[]) : (data?.records ?? []);
      const imageMap: Record<string, string> = {};
      const availableOptions: CatalogOption[] = [];

      for (const p of records) {
        const image = typeof p.main_image === 'string' ? p.main_image : '';
        if (image) imageMap[p.id] = image;
        if (p.attributes?.in_stock) {
          availableOptions.push({
            id: p.id,
            sku: (p as { sku?: string }).sku,
            title: p.title,
            brand: String(p.attributes?.brand ?? ''),
            price: round2(Number(p.attributes?.price) || 0),
            image,
          });
        }
      }

      return { availableOptions, imageMap };
    },
    staleTime: 60_000,
  });

  const catalogOptions = catalogData?.availableOptions ?? [];
  const imageMap = catalogData?.imageMap ?? {};

  const activeItemIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);

  // Ítems originales que fueron removidos o sustituidos en esta sesión de edición
  const removedOriginals = useMemo(
    () => order.items.filter((orig) => !activeItemIds.has(orig.id)),
    [order.items, activeItemIds]
  );

  const handleSetQuantity = (id: string, nextQty: number) => {
    const safeQty = Math.max(1, Math.min(999, Math.floor(nextQty) || 1));
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, quantity: safeQty } : item))
    );
  };

  const handleRemove = (id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id));
  };

  const handleAddProduct = (product: CatalogOption | null) => {
    if (!product) return;
    setItems((prev) =>
      mergeOrderItem(prev, {
        id: product.id,
        title: product.title,
        price: product.price,
        quantity: 1,
      })
    );
    setOutOfStockIds((prev) => prev.filter((id) => id !== product.id));
    setAddValue(null);
  };

  const handleRestoreProduct = (originalItem: OrderItem) => {
    setItems((prev) => mergeOrderItem(prev, { ...originalItem }));
    setOutOfStockIds((prev) => prev.filter((id) => id !== originalItem.id));
  };

  const handleToggleOutOfStock = (productId: string, checked: boolean) => {
    setOutOfStockIds((prev) => {
      if (checked) return prev.includes(productId) ? prev : [...prev, productId];
      return prev.filter((id) => id !== productId);
    });
  };

  const previousTotal = round2(order.totalUSD);
  const newTotal = useMemo(
    () =>
      round2(
        items.reduce((acc, item) => acc + round2(item.price * item.quantity), 0)
      ),
    [items]
  );

  const handleSave = () => {
    const validOosIds = outOfStockIds.filter((id) => !activeItemIds.has(id));
    onSave(order.id, {
      items,
      out_of_stock_ids: validOosIds,
      edit_reason: editReason.trim(),
    });
  };

  return (
    <Dialog open onClose={() => !isSaving && onClose()} maxWidth="sm" fullWidth fullScreen={isMobile}>
      <DialogTitle fontWeight={700} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <span>Editar Pedido {order.id}</span>
        {(order.revision ?? 1) > 1 && (
          <Chip label={`Rev. #${order.revision}`} size="small" color="info" variant="outlined" />
        )}
      </DialogTitle>

      <DialogContent dividers>
        <Typography variant="subtitle2" color="text.secondary" mb={2}>
          Cliente: <strong>{order.client?.name}</strong> ({order.client?.phone})
        </Typography>

        {/* Buscador para agregar producto de la vitrina */}
        <Box mb={2.5}>
          <Autocomplete
            size="small"
            options={catalogOptions}
            loading={catalogLoading}
            value={addValue}
            onChange={(_, val) => handleAddProduct(val)}
            getOptionLabel={(opt) => `${opt.title}${opt.sku ? ` (${opt.sku})` : ''} — $${opt.price.toFixed(2)}`}
            isOptionEqualToValue={(opt, val) => opt.id === val.id}
            noOptionsText="No hay productos disponibles en vitrina"
            renderOption={(props, opt) => {
              const { key, ...rest } = props;
              const alreadyIn = activeItemIds.has(opt.id);
              return (
                <li key={key} {...rest}>
                  <Box sx={{ display: 'flex', alignItems: 'center', width: '100%', gap: 1.5 }}>
                    <ProductThumb src={opt.image} title={opt.title} size={40} />
                    <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                      <Typography variant="body2" fontWeight={600} noWrap>
                        {opt.title}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" noWrap display="block">
                        {[opt.brand, opt.sku].filter(Boolean).join(' • ') || 'Disponible'}
                        {alreadyIn ? ' • Ya en pedido (+1)' : ''}
                      </Typography>
                    </Box>
                    <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ flexShrink: 0 }}>
                      ${opt.price.toFixed(2)}
                    </Typography>
                  </Box>
                </li>
              );
            }}
            renderInput={(params) => (
              <TextField
                {...params}
                label="Agregar producto disponible al pedido"
                placeholder="Buscar por nombre o SKU..."
                InputProps={{
                  ...params.InputProps,
                  startAdornment: (
                    <>
                      <AddShoppingCartIcon fontSize="small" sx={{ mr: 1, color: 'text.secondary' }} />
                      {params.InputProps.startAdornment}
                    </>
                  ),
                }}
              />
            )}
          />
        </Box>

        {/* Lista de líneas actuales */}
        <Stack spacing={1.5}>
          {items.map((item) => {
            const lineSubtotal = round2(item.price * item.quantity);
            return (
              <Box
                key={item.id}
                sx={{
                  p: 1.5,
                  borderRadius: 1.5,
                  border: '1px solid',
                  borderColor: 'divider',
                  bgcolor: 'background.default',
                }}
              >
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1.25, flexWrap: 'wrap' }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, flexGrow: 1, minWidth: 180 }}>
                    <ProductThumb src={imageMap[item.id]} title={item.title} size={42} />
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" fontWeight={600}>
                        {item.title}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        ${item.price.toFixed(2)} c/u • Subtotal: <strong>${lineSubtotal.toFixed(2)}</strong>
                      </Typography>
                    </Box>
                  </Box>

                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Stack direction="row" alignItems="center" sx={{ bgcolor: 'action.hover', borderRadius: 1 }}>
                      <IconButton
                        size="small"
                        aria-label="Disminuir cantidad"
                        disabled={item.quantity <= 1 || isSaving}
                        onClick={() => handleSetQuantity(item.id, item.quantity - 1)}
                        sx={{ minWidth: 32, minHeight: 32 }}
                      >
                        <RemoveIcon fontSize="small" />
                      </IconButton>
                      <TextField
                        type="number"
                        size="small"
                        value={item.quantity}
                        disabled={isSaving}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          if (!Number.isNaN(parsed)) handleSetQuantity(item.id, parsed);
                        }}
                        inputProps={{
                          min: 1,
                          max: 999,
                          'aria-label': `Cantidad de ${item.title}`,
                          style: { textAlign: 'center', width: 36, padding: '4px 2px', fontWeight: 700, fontSize: '0.875rem' },
                        }}
                        variant="standard"
                        InputProps={{ disableUnderline: true }}
                      />
                      <IconButton
                        size="small"
                        aria-label="Aumentar cantidad"
                        disabled={item.quantity >= 999 || isSaving}
                        onClick={() => handleSetQuantity(item.id, item.quantity + 1)}
                        sx={{ minWidth: 32, minHeight: 32 }}
                      >
                        <AddIcon fontSize="small" />
                      </IconButton>
                    </Stack>

                    <Tooltip title="Quitar del pedido">
                      <IconButton
                        size="small"
                        color="error"
                        aria-label="Eliminar producto de la orden"
                        disabled={isSaving}
                        onClick={() => handleRemove(item.id)}
                        sx={{ minWidth: 34, minHeight: 34 }}
                      >
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Box>
              </Box>
            );
          })}

          {items.length === 0 && (
            <Alert severity="warning">
              El pedido quedó sin productos. Agrega un producto disponible arriba o descarta el pedido por completo.
            </Alert>
          )}
        </Stack>

        {/* Sincronización de disponibilidad y restauración para ítems quitados */}
        {removedOriginals.length > 0 && (
          <Box
            mt={2.5}
            p={1.5}
            borderRadius={1.5}
            border="1px solid"
            borderColor="warning.main"
            sx={{ bgcolor: 'background.paper' }}
          >
            <Typography variant="subtitle2" fontWeight={700} color="warning.dark" mb={0.5}>
              Productos quitados — Disponibilidad en vitrina
            </Typography>
            <Typography variant="caption" color="text.secondary" display="block" mb={1.25}>
              Activa el interruptor si el producto fue quitado por falta de disponibilidad para marcarlo como Agotado en el catálogo general, o restáuralo si se quitó por error.
            </Typography>
            <Stack spacing={1}>
              {removedOriginals.map((removed) => {
                const isMarkedOos = outOfStockIds.includes(removed.id);
                return (
                  <Box
                    key={removed.id}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 1,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, flexGrow: 1, minWidth: 200 }}>
                      <ProductThumb src={imageMap[removed.id]} title={removed.title} size={32} />
                      <FormControlLabel
                        sx={{ m: 0 }}
                        control={
                          <Switch
                            size="small"
                            color="warning"
                            checked={isMarkedOos}
                            disabled={isSaving}
                            onChange={(e) => handleToggleOutOfStock(removed.id, e.target.checked)}
                          />
                        }
                        label={
                          <Typography variant="body2">
                            Marcar <strong>{removed.title}</strong> como Agotado
                          </Typography>
                        }
                      />
                    </Box>
                    <Button
                      size="small"
                      variant="outlined"
                      color="primary"
                      startIcon={<UndoIcon fontSize="small" />}
                      disabled={isSaving}
                      onClick={() => handleRestoreProduct(removed)}
                    >
                      Deshacer / Restaurar
                    </Button>
                  </Box>
                );
              })}
            </Stack>
          </Box>
        )}

        <FormControl fullWidth size="small" sx={{ mt: 2.5 }} disabled={isSaving}>
          <InputLabel id="order-edit-reason-label" shrink>
            Motivo del ajuste (opcional)
          </InputLabel>
          <Select
            labelId="order-edit-reason-label"
            id="order-edit-reason"
            value={editReason}
            label="Motivo del ajuste (opcional)"
            displayEmpty
            onChange={(e) => setEditReason(String(e.target.value))}
          >
            <MenuItem value="">
              <em>Sin especificar</em>
            </MenuItem>
            {editReason &&
              !EDIT_REASON_OPTIONS.includes(
                editReason as (typeof EDIT_REASON_OPTIONS)[number]
              ) && <MenuItem value={editReason}>{editReason}</MenuItem>}
            {EDIT_REASON_OPTIONS.map((option) => (
              <MenuItem key={option} value={option}>
                {option}
              </MenuItem>
            ))}
          </Select>
        </FormControl>

        <Divider sx={{ my: 2 }} />

        {/* Resumen dinámico de totales */}
        <Stack spacing={0.75}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Typography variant="body2" color="text.secondary">Total anterior:</Typography>
            <Typography variant="body2" fontWeight={600} color="text.secondary">
              ${previousTotal.toFixed(2)}
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Typography variant="subtitle1" fontWeight={800}>Nuevo Total:</Typography>
            <Typography variant="h6" fontWeight={800} color="primary.main">
              ${newTotal.toFixed(2)}
            </Typography>
          </Box>
        </Stack>
      </DialogContent>

      <DialogActions sx={{ p: 2, gap: 1, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Box>
          {items.length === 0 && onDiscardOrder && (
            <Button
              variant="outlined"
              color="error"
              disabled={isSaving}
              onClick={() => onDiscardOrder(order.id)}
            >
              Descartar Pedido
            </Button>
          )}
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button onClick={onClose} color="inherit" disabled={isSaving}>
            Cancelar
          </Button>
          <Button
            variant="contained"
            color="primary"
            onClick={handleSave}
            disabled={items.length === 0 || isSaving}
          >
            {isSaving ? 'Guardando...' : 'Guardar Cambios'}
          </Button>
        </Box>
      </DialogActions>
    </Dialog>
  );
}

export default function OrderEditModal({
  open,
  order,
  isSaving = false,
  onClose,
  onSave,
  onDiscardOrder,
}: OrderEditModalProps) {
  if (!open || !order) return null;
  return (
    <OrderEditModalContent
      key={`${order.id}-${order.revision ?? 1}`}
      order={order}
      isSaving={isSaving}
      onClose={onClose}
      onSave={onSave}
      onDiscardOrder={onDiscardOrder}
    />
  );
}
