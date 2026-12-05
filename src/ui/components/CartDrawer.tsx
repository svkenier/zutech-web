import { useState } from 'react';
import Drawer from '@mui/material/Drawer';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Divider from '@mui/material/Divider';
import RadioGroup from '@mui/material/RadioGroup';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import CloseIcon from '@mui/icons-material/Close';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import DeleteIcon from '@mui/icons-material/Delete';
import ShoppingCartIcon from '@mui/icons-material/ShoppingCart';
import WhatsAppIcon from '@mui/icons-material/WhatsApp';
import DeliveryDiningOutlinedIcon from '@mui/icons-material/DeliveryDiningOutlined';
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined';
import PaymentsOutlinedIcon from '@mui/icons-material/PaymentsOutlined';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import FormControl from '@mui/material/FormControl';
import InputLabel from '@mui/material/InputLabel';
import FormHelperText from '@mui/material/FormHelperText';
import { useCart } from '@ui/context/CartContext';
import { ITEM_IMAGE_FALLBACK } from '@core/coreConfig';
import { get, post, formatApiError } from '@core/api/client';
import Snackbar from '@mui/material/Snackbar';
import Alert from '@mui/material/Alert';
import CircularProgress from '@mui/material/CircularProgress';
import { useTheme, alpha } from '@mui/material/styles';
import { useFormik } from 'formik';
import * as Yup from 'yup';
import { getCheckoutUrl, openWhatsApp } from '@ui/utils/whatsapp';

const VALID_PAYMENT_METHODS = ['pago_movil', 'transferencia', 'zelle', 'binance', 'efectivo'] as const;

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  pago_movil: 'Pago Móvil',
  transferencia: 'Transferencia Bancaria',
  zelle: 'Zelle',
  binance: 'Binance Pay (USDT)',
  efectivo: 'Dólares en Efectivo',
};

const validationSchema = Yup.object({
  name: Yup.string()
    .transform((v) => (typeof v === 'string' ? v.trim() : v))
    .min(3, 'El nombre completo es requerido (mín. 3 caracteres)')
    .required('El nombre completo es requerido'),
  phone: Yup.string()
    .transform((v) => (typeof v === 'string' ? v.trim() : v))
    .matches(/^[0-9+\-\s()]+$/, 'Ingresa un número de contacto válido')
    .test('min-digits', 'Ingresa un número de contacto con al menos 7 dígitos', (val) => {
      if (!val) return false;
      return val.replace(/\D/g, '').length >= 7;
    })
    .required('Ingresa un número de contacto válido'),
  deliveryMethod: Yup.string()
    .oneOf(['pickup', 'delivery'], 'Selecciona un método de entrega')
    .required('Selecciona un método de entrega'),
  paymentMethod: Yup.string()
    .oneOf([...VALID_PAYMENT_METHODS], 'Selecciona un método de pago válido')
    .when('deliveryMethod', {
      is: 'delivery',
      then: (schema) =>
        schema.notOneOf(['efectivo'], 'El pago en efectivo solo aplica para retiro en tienda (Pick up)'),
    })
    .required('Selecciona un método de pago'),
});

import { useQuery } from '@tanstack/react-query';

export default function CartDrawer() {
  const { cartItems, isCartOpen, setIsCartOpen, updateQuantity, removeFromCart, subtotal, clearCart, canCheckout, removeUnavailableItems } = useCart();
  const { data: settings } = useQuery<any>({ queryKey: ['settings'], queryFn: () => get('/settings'), staleTime: 60000 });
  const [checkoutMode, setCheckoutMode] = useState(false);
  const [errorToast, setErrorToast] = useState('');
  const [cashClearedNotice, setCashClearedNotice] = useState(false);

  const formik = useFormik({
    initialValues: {
      name: '',
      phone: '',
      deliveryMethod: 'pickup',
      paymentMethod: ''
    },
    validationSchema: validationSchema,
    onSubmit: async (values, { setSubmitting }) => {
      if (!canCheckout) return;

      setErrorToast('');

      try {
        const cleanName = values.name.trim();
        const cleanPhone = values.phone.trim();
        const payload = {
          client: { name: cleanName, phone: cleanPhone },
          delivery: { method: values.deliveryMethod, address: '' },
          payment_method: values.paymentMethod,
          items: cartItems.map(i => ({ id: i.id, title: i.title, quantity: i.quantity, price: i.price })),
          totalUSD: subtotal
        };

        const res = await post<{ success?: boolean, ok?: boolean, orderId: string }>('/public/orders', payload);

        if ((res.success || res.ok) && res.orderId) {
          const whatsappNumber = settings?.whatsapp || '';
          
          let itemsText = '';
          cartItems.forEach(item => {
            itemsText += `- ${item.quantity}x ${item.title} ($${(item.price * item.quantity).toFixed(2)})\n`;
          });
          itemsText = itemsText.trimEnd();
          
          const isDelivery = values.deliveryMethod === 'delivery';
          const deliveryInstructions = isDelivery
            ? `*Delivery (costo adicional):* El envío tiene un costo extra según tu zona (no incluido en este monto). Compártenos tu ubicación por este chat para cotizarlo.`
            : `*Retiro en tienda (Pick up):* Espera que te escribamos a la brevedad para confirmar los productos de tu orden.`;

          const paymentInstructions =
            values.paymentMethod === 'efectivo'
              ? `*Pago:* Realizarás el pago en efectivo al retirar en tienda una vez confirmada tu orden.`
              : isDelivery
                ? `*Confirmación y pago:* Espera que te escribamos a la brevedad para confirmar los productos de tu orden y enviarte los datos para realizar el pago.`
                : `*Datos de pago:* Por este chat te enviaremos los datos para realizar el pago una vez confirmada tu orden.`;

          const whatsappUrl = getCheckoutUrl(whatsappNumber, {
            orderId: res.orderId,
            name: cleanName,
            phone: cleanPhone,
            deliveryMethod: values.deliveryMethod === 'pickup' ? 'Retiro en Tienda' : 'Delivery',
            paymentMethod: PAYMENT_METHOD_LABELS[values.paymentMethod] ?? values.paymentMethod,
            itemsText,
            total: subtotal.toFixed(2),
            deliveryInstructions,
            paymentInstructions
          });
          
          openWhatsApp(whatsappUrl);
          clearCart();
          setIsCartOpen(false);
          setCheckoutMode(false);
          setCashClearedNotice(false);
          formik.resetForm();
        }
      } catch (err: any) {
        if (err?.status === 409 || err?.message?.includes('409') || err?.message?.includes('precio')) {
          setErrorToast('⚠️ Los precios del catálogo han cambiado. Por favor recarga la página para ver los precios actualizados.');
        } else {
          setErrorToast(formatApiError(err, 'Error procesando la orden'));
        }
      } finally {
        setSubmitting(false);
      }
    }
  });

  const validationMessages = Object.values(formik.errors).filter(
    (msg): msg is string => typeof msg === 'string' && msg.length > 0
  );
  const showSubmitValidationAlert = checkoutMode && formik.submitCount > 0 && validationMessages.length > 0;

  const theme = useTheme();

  return (
    <Drawer
      anchor="right"
      open={isCartOpen}
      onClose={() => setIsCartOpen(false)}
      PaperProps={{
        sx: { 
          width: { xs: '100%', sm: 400 }, 
          bgcolor: alpha(theme.palette.background.default, 0.95), 
          backdropFilter: 'blur(10px)',
          backgroundImage: 'none',
          borderLeft: '1px solid',
          borderColor: 'divider'
        }
      }}
    >
      <Box sx={{ p: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: 1, borderColor: 'divider' }}>
        <Typography variant="h6" fontWeight={700} display="flex" alignItems="center" gap={1}>
          <ShoppingCartIcon color="primary" /> Mi Carrito
        </Typography>
        <IconButton 
          onClick={() => setIsCartOpen(false)} 
          aria-label="Cerrar carrito de compras"
          sx={{ minWidth: 44, minHeight: 44 }}
        >
          <CloseIcon />
        </IconButton>
      </Box>

      <Box sx={{ flexGrow: 1, overflowY: 'auto', p: 2 }}>
        {cartItems.length === 0 ? (
          <Box sx={{ textAlign: 'center', py: 8 }}>
            <ShoppingCartIcon sx={{ fontSize: 64, color: 'text.secondary', opacity: 0.5, mb: 2 }} />
            <Typography variant="h6" color="text.secondary">Tu carrito está vacío</Typography>
          </Box>
        ) : checkoutMode ? (
          <form id="checkout-form" onSubmit={formik.handleSubmit}>
            <Typography variant="subtitle1" fontWeight={700} mb={2}>Datos del Cliente</Typography>
            <Stack spacing={2}>
              <TextField 
                label="Nombre Completo" 
                name="name"
                value={formik.values.name}
                onChange={formik.handleChange}
                onBlur={formik.handleBlur}
                error={formik.touched.name && Boolean(formik.errors.name)}
                helperText={formik.touched.name && formik.errors.name}
                fullWidth 
              />
              <TextField 
                label="Teléfono" 
                name="phone"
                value={formik.values.phone}
                onChange={formik.handleChange}
                onBlur={formik.handleBlur}
                error={formik.touched.phone && Boolean(formik.errors.phone)}
                helperText={formik.touched.phone && formik.errors.phone}
                fullWidth 
              />
              
              <Divider sx={{ my: 1 }} />
              <Typography variant="subtitle1" fontWeight={700}>Método de Entrega</Typography>
              
              <FormControl error={formik.touched.deliveryMethod && Boolean(formik.errors.deliveryMethod)}>
                <RadioGroup 
                  name="deliveryMethod"
                  value={formik.values.deliveryMethod} 
                  onChange={(e) => {
                    const nextDelivery = e.target.value;
                    formik.setFieldValue('deliveryMethod', nextDelivery);
                    if (nextDelivery === 'delivery' && formik.values.paymentMethod === 'efectivo') {
                      formik.setFieldValue('paymentMethod', '');
                      setCashClearedNotice(true);
                    } else {
                      setCashClearedNotice(false);
                    }
                  }}
                >
                  <FormControlLabel value="pickup" control={<Radio />} label="Pick up (Gran bazar local # 326 y 327)" />
                  <FormControlLabel value="delivery" control={<Radio />} label="Delivery" />
                </RadioGroup>
                {formik.touched.deliveryMethod && formik.errors.deliveryMethod && (
                  <FormHelperText>{formik.errors.deliveryMethod}</FormHelperText>
                )}
              </FormControl>

              <Divider sx={{ my: 1 }} />
              <Typography variant="subtitle1" fontWeight={700}>Método de Pago</Typography>
              
              {cashClearedNotice && (
                <Alert severity="info" onClose={() => setCashClearedNotice(false)} sx={{ py: 0.5 }}>
                  El pago en efectivo solo aplica para retiro en tienda (Pick up). Selecciona otro método de pago.
                </Alert>
              )}

              <FormControl fullWidth error={formik.touched.paymentMethod && Boolean(formik.errors.paymentMethod)}>
                <InputLabel id="payment-method-label">Selecciona tu pago</InputLabel>
                <Select
                  labelId="payment-method-label"
                  name="paymentMethod"
                  value={formik.values.paymentMethod}
                  label="Selecciona tu pago"
                  onChange={(e) => {
                    setCashClearedNotice(false);
                    formik.handleChange(e);
                  }}
                  onBlur={formik.handleBlur}
                >
                  <MenuItem value="pago_movil">Pago Móvil</MenuItem>
                  <MenuItem value="transferencia">Transferencia Bancaria</MenuItem>
                  <MenuItem value="zelle">Zelle</MenuItem>
                  <MenuItem value="binance">Binance Pay (USDT)</MenuItem>
                  {formik.values.deliveryMethod === 'pickup' && (
                    <MenuItem value="efectivo">Dólares en Efectivo</MenuItem>
                  )}
                </Select>
                {formik.touched.paymentMethod && formik.errors.paymentMethod && (
                  <FormHelperText>{formik.errors.paymentMethod}</FormHelperText>
                )}
              </FormControl>
            </Stack>
          </form>
        ) : (
          <Stack spacing={2}>
            {cartItems.map(item => (
              <Box key={item.id} sx={{ display: 'flex', gap: 2, bgcolor: 'background.paper', p: 1.5, borderRadius: 1, border: '1px solid', borderColor: 'divider', opacity: item.inStock ? 1 : 0.5 }}>
                <Box
                  component="img"
                  src={item.image || ITEM_IMAGE_FALLBACK}
                  alt={item.title}
                  sx={{ width: 60, height: 60, objectFit: 'contain', bgcolor: 'rgba(255,255,255,0.05)', borderRadius: 1 }}
                />
                <Box sx={{ flexGrow: 1 }}>
                  <Typography variant="body2" fontWeight={600} sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {item.title} {(!item.inStock) && <Typography component="span" color="error" variant="caption" fontWeight={700} ml={1}>(Agotado)</Typography>}
                  </Typography>
                  <Typography variant="caption" color={item.inStock ? "primary.main" : "text.secondary"} fontWeight={700}>${item.price.toFixed(2)}</Typography>
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 1 }}>
                    <Stack direction="row" alignItems="center" spacing={1} sx={{ bgcolor: 'action.hover', borderRadius: 1 }}>
                      <IconButton 
                        size="small" 
                        aria-label="Disminuir cantidad"
                        onClick={() => updateQuantity(item.id, item.quantity - 1)}
                        sx={{ minWidth: 44, minHeight: 44 }}
                      >
                        <RemoveIcon fontSize="small" />
                      </IconButton>
                      <Typography variant="body2" fontWeight={600}>{item.quantity}</Typography>
                      <IconButton 
                        size="small" 
                        aria-label="Aumentar cantidad"
                        onClick={() => updateQuantity(item.id, item.quantity + 1)}
                        sx={{ minWidth: 44, minHeight: 44 }}
                      >
                        <AddIcon fontSize="small" />
                      </IconButton>
                    </Stack>
                    <IconButton 
                      size="small" 
                      color="error" 
                      aria-label="Eliminar producto del carrito"
                      onClick={() => removeFromCart(item.id)}
                      sx={{ minWidth: 44, minHeight: 44 }}
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </Box>
                </Box>
              </Box>
            ))}
          </Stack>
        )}
      </Box>

      {cartItems.length > 0 && (
        <Box sx={{ p: 2, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 2 }}>
            <Typography variant="subtitle1" fontWeight={700}>Total a pagar:</Typography>
            <Typography variant="h6" fontWeight={800} color="primary.main">${subtotal.toFixed(2)}</Typography>
          </Box>
          {checkoutMode && formik.values.deliveryMethod === 'delivery' && (
            <Typography variant="caption" color="warning.dark" sx={{ display: 'block', mb: 2, lineHeight: 1.3, fontWeight: 600, p: 1, borderRadius: 1, backgroundColor: 'rgba(237, 108, 2, 0.1)' }}>
              <DeliveryDiningOutlinedIcon sx={{ fontSize: 18, mr: 0.75, verticalAlign: 'text-bottom' }} />
              <strong>Delivery (costo adicional):</strong> El envío tiene un costo extra según tu zona y no está incluido en este monto. Espera a que te escribamos a la brevedad para confirmar los productos de tu orden, cotizar el delivery y enviarte los datos para realizar el pago.
            </Typography>
          )}
          {checkoutMode && formik.values.deliveryMethod === 'pickup' && ['pago_movil', 'transferencia', 'zelle', 'binance'].includes(formik.values.paymentMethod) && (
            <Typography variant="caption" color="info.dark" sx={{ display: 'block', mb: 2, lineHeight: 1.3, fontWeight: 600, p: 1, borderRadius: 1, backgroundColor: 'rgba(2, 136, 209, 0.1)' }}>
              <ReceiptLongOutlinedIcon sx={{ fontSize: 18, mr: 0.75, verticalAlign: 'text-bottom' }} />
              <strong>Confirmación y pago:</strong> Espera a que te escribamos a la brevedad para confirmar los productos de tu orden y enviarte los datos para realizar el pago.
            </Typography>
          )}
          {checkoutMode && formik.values.paymentMethod === 'efectivo' && (
            <Typography variant="caption" color="success.dark" sx={{ display: 'block', mb: 2, lineHeight: 1.3, fontWeight: 600, p: 1, borderRadius: 1, backgroundColor: 'rgba(46, 125, 50, 0.1)' }}>
              <PaymentsOutlinedIcon sx={{ fontSize: 18, mr: 0.75, verticalAlign: 'text-bottom' }} />
              <strong>Confirmación y pago en tienda:</strong> Espera a que te escribamos a la brevedad para confirmar los productos de tu orden. Pagarás el monto exacto en efectivo al retirar en tienda.
            </Typography>
          )}
          {!canCheckout && cartItems.length > 0 && (
            <Button variant="outlined" color="warning" fullWidth sx={{ mb: 2 }} onClick={removeUnavailableItems}>
              Remover no disponibles
            </Button>
          )}
          {showSubmitValidationAlert && (
            <Alert severity="error" sx={{ mb: 1.5, py: 0.5 }}>
              Completa los datos obligatorios antes de continuar: {validationMessages[0]}
            </Alert>
          )}
          {checkoutMode ? (
            <Box>
              <Stack direction="row" spacing={1}>
                <Button variant="outlined" fullWidth onClick={() => setCheckoutMode(false)} disabled={formik.isSubmitting}>Atrás</Button>
                <Button 
                  type="submit" 
                  form="checkout-form" 
                  variant="contained" 
                  color="primary" 
                  fullWidth 
                  startIcon={formik.isSubmitting ? <CircularProgress size={20} color="inherit" /> : <WhatsAppIcon />}
                  disabled={!canCheckout || formik.isSubmitting}
                >
                  Hacer Pedido
                </Button>
              </Stack>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 0.75,
                  mt: 1.25,
                  textAlign: 'center',
                  lineHeight: 1.35,
                }}
              >
                <WhatsAppIcon sx={{ fontSize: 15, color: 'success.main', flexShrink: 0 }} />
                <span>
                  Al abrirse WhatsApp, recuerda pulsar <strong>Enviar</strong> dentro del chat para completar el envío de tu pedido.
                </span>
              </Typography>
            </Box>
          ) : (
            <Button variant="contained" color="primary" fullWidth size="large" onClick={() => setCheckoutMode(true)} sx={{ fontWeight: 700 }} disabled={!canCheckout}>
              Procesar Compra
            </Button>
          )}
        </Box>
      )}

      <Snackbar open={!!errorToast} autoHideDuration={6000} onClose={() => setErrorToast('')} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert onClose={() => setErrorToast('')} severity="error" sx={{ width: '100%', borderRadius: 2, boxShadow: 3 }}>
          {errorToast}
        </Alert>
      </Snackbar>
    </Drawer>
  );
}
