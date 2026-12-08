import React, { useState, useEffect, useMemo } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../../firebase/config';
import XLSX from 'xlsx-js-style';
import {
  ShoppingBag,
  Search,
  Calendar,
  Truck,
  FileSpreadsheet,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Package,
  FileText,
  Clock,
  User,
  Layers,
  List,
  RotateCcw,
  DollarSign,
} from 'lucide-react';
import { formatDate, formatTime, toInputDatePY, todayStrPY } from '../../utils/dateUtils';

const MONTH_NAMES = [
  { value: '01', label: 'Enero' },
  { value: '02', label: 'Febrero' },
  { value: '03', label: 'Marzo' },
  { value: '04', label: 'Abril' },
  { value: '05', label: 'Mayo' },
  { value: '06', label: 'Junio' },
  { value: '07', label: 'Julio' },
  { value: '08', label: 'Agosto' },
  { value: '09', label: 'Septiembre' },
  { value: '10', label: 'Octubre' },
  { value: '11', label: 'Noviembre' },
  { value: '12', label: 'Diciembre' },
];

const NON_PROVIDER_LABELS = new Set([
  '',
  '-',
  'stock inicial (mercadería existente)',
  'stock inicial',
  'ajuste de inventario',
  'merma',
  'pérdida',
  'consumo interno',
]);

const g = (n) => `₲ ${Math.round(n || 0).toLocaleString('es-PY')}`;

export default function PurchasesHistory() {
  const [purchases, setPurchases] = useState([]);
  const [providersList, setProvidersList] = useState([]);
  const [loading, setLoading] = useState(true);

  // Obtener año y mes actual en zona horaria de Paraguay (yyyy-MM-dd)
  const todayPY = useMemo(() => todayStrPY(), []);
  const currentYearPY = todayPY.slice(0, 4);
  const currentMonthPY = todayPY.slice(5, 7);

  // --- FILTROS ---
  // 'all' | 'month' | 'year' | 'range'
  const [periodMode, setPeriodMode] = useState('all');
  const [selectedMonth, setSelectedMonth] = useState(currentMonthPY);
  const [selectedYear, setSelectedYear] = useState(currentYearPY);
  const [dateStart, setDateStart] = useState('');
  const [dateEnd, setDateEnd] = useState('');
  const [providerFilter, setProviderFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');

  // --- VISTA Y EXPANSIÓN ---
  // 'entries' (por compra/factura) | 'items' (detalle línea por línea de productos)
  const [viewMode, setViewMode] = useState('entries');
  const [expandedIds, setExpandedIds] = useState(new Set());

  // --- PAGINACIÓN ---
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(15);

  useEffect(() => {
    const fetchAllPurchases = async () => {
      setLoading(true);
      try {
        const [entriesSnap, logsSnap, prodSnap, provSnap] = await Promise.all([
          getDocs(collection(db, 'stock_entries')),
          getDocs(collection(db, 'inventory_logs')),
          getDocs(collection(db, 'products')),
          getDocs(collection(db, 'providers')),
        ]);

        // Mapa de productos para enriquecer Categoría y SKU
        const productById = new Map();
        const productByName = new Map();
        prodSnap.docs.forEach(d => {
          const data = { id: d.id, ...d.data() };
          productById.set(d.id, data);
          if (data.name) productByName.set(data.name.trim().toLowerCase(), data);
        });

        const resolveProductMeta = (pid, pName) => {
          let prod = pid ? productById.get(pid) : null;
          if (!prod && pName) {
            const rawLower = pName.trim().toLowerCase();
            const baseLower = pName.split(' / ')[0].trim().toLowerCase();
            prod = productByName.get(rawLower) || productByName.get(baseLower) || null;
          }
          if (!prod) return { category: 'Sin categoría', sku: '' };

          // Si es variante ("Producto / Variante"), buscar SKU de la variante si existe
          let sku = prod.sku || prod.barcode || '';
          if (pName && pName.includes(' / ') && Array.isArray(prod.variants)) {
            const varPart = pName.split(' / ').slice(1).join(' / ').trim().toLowerCase();
            const matchedVar = prod.variants.find(v => (v.name || '').trim().toLowerCase() === varPart);
            if (matchedVar?.sku) sku = matchedVar.sku;
          }
          return {
            category: prod.category || 'Sin categoría',
            sku,
          };
        };

        // Mapa de proveedores para RUC y nombre canónico
        const providerMap = new Map();
        provSnap.docs.forEach(d => {
          const p = d.data();
          const name = (p.name || '').trim();
          if (name) {
            providerMap.set(name.toLowerCase(), {
              name,
              ruc: p.ruc || '',
              phone: p.phone || '',
            });
          }
        });

        const unifiedPurchases = [];

        // 1. Compras formales desde Entrada de Mercadería (stock_entries)
        entriesSnap.docs.forEach(d => {
          const entry = d.data();
          const dateObj = entry.date?.toDate ? entry.date.toDate() : new Date(entry.date);
          if (isNaN(dateObj.getTime())) return;

          const dateKeyPY = toInputDatePY(dateObj); // yyyy-MM-dd en hora Paraguay
          const rawSup = (entry.supplier || 'Proveedor no especificado').trim();
          const provMeta = providerMap.get(rawSup.toLowerCase());
          const supplierName = provMeta?.name || rawSup;
          const supplierRuc = provMeta?.ruc || '';

          if (!NON_PROVIDER_LABELS.has(supplierName.toLowerCase()) && !providerMap.has(supplierName.toLowerCase())) {
            providerMap.set(supplierName.toLowerCase(), { name: supplierName, ruc: '', phone: '' });
          }

          const items = (entry.items || []).map((it, idx) => {
            const qty = parseFloat(it.qtyIn) || 0;
            const unitCost = parseFloat(it.newCost) || 0;
            const subtotal = Math.round(qty * unitCost);
            const meta = resolveProductMeta(it.productId, it.productName);
            return {
              lineId: `${d.id}_${idx}`,
              productId: it.productId || '',
              productName: it.productName || 'Producto',
              category: meta.category,
              sku: meta.sku,
              qty,
              unitCost,
              subtotal,
            };
          });

          const itemsSubtotal = items.reduce((acc, i) => acc + i.subtotal, 0);
          const cashPaid = entry.totalCost !== null && entry.totalCost !== undefined && entry.totalCost !== ''
            ? parseFloat(entry.totalCost) || 0
            : null;
          const effectiveTotal = cashPaid !== null && cashPaid > 0 ? cashPaid : itemsSubtotal;
          const totalUnits = items.reduce((acc, i) => acc + i.qty, 0);

          unifiedPurchases.push({
            id: d.id,
            sourceType: 'stock_entry',
            sourceLabel: 'Entrada Mercadería',
            dateObj,
            dateKeyPY,
            yearPY: dateKeyPY.slice(0, 4),
            monthPY: dateKeyPY.slice(5, 7),
            supplier: supplierName,
            supplierRuc,
            invoiceNo: entry.invoiceNo || '',
            notes: entry.notes || '',
            registeredBy: entry.registeredBy || 'Admin',
            items,
            totalItems: items.length,
            totalUnits,
            itemsSubtotal,
            cashPaid,
            effectiveTotal,
          });
        });

        // 2. Ingresos manuales de stock que tengan proveedor asignado y no provengan de stock_entry
        logsSnap.docs.forEach(d => {
          const log = d.data();
          if (log.entrySource === 'stock_entry') return;
          const qty = parseFloat(log.change) || 0;
          if (qty <= 0) return;

          const rawSup = (log.supplierName || log.supplier || '').trim();
          if (!rawSup || NON_PROVIDER_LABELS.has(rawSup.toLowerCase())) return;

          const dateObj = log.date?.toDate ? log.date.toDate() : new Date(log.date);
          if (isNaN(dateObj.getTime())) return;

          const dateKeyPY = toInputDatePY(dateObj);
          const provMeta = providerMap.get(rawSup.toLowerCase());
          const supplierName = provMeta?.name || rawSup;
          const supplierRuc = provMeta?.ruc || '';

          if (!providerMap.has(supplierName.toLowerCase())) {
            providerMap.set(supplierName.toLowerCase(), { name: supplierName, ruc: '', phone: '' });
          }

          const unitCost = parseFloat(log.unitCost) || 0;
          const subtotal = Math.round(qty * unitCost);
          const meta = resolveProductMeta(log.productId, log.variantName);

          const singleItem = {
            lineId: `${d.id}_0`,
            productId: log.productId || '',
            productName: log.variantName || 'Producto',
            category: meta.category,
            sku: meta.sku,
            qty,
            unitCost,
            subtotal,
          };

          unifiedPurchases.push({
            id: `LOG_${d.id}`,
            sourceType: 'manual_log',
            sourceLabel: log.reason || 'Ajuste con Proveedor',
            dateObj,
            dateKeyPY,
            yearPY: dateKeyPY.slice(0, 4),
            monthPY: dateKeyPY.slice(5, 7),
            supplier: supplierName,
            supplierRuc,
            invoiceNo: '',
            notes: log.note || '',
            registeredBy: log.user || 'Admin',
            items: [singleItem],
            totalItems: 1,
            totalUnits: qty,
            itemsSubtotal: subtotal,
            cashPaid: null,
            effectiveTotal: subtotal,
          });
        });

        unifiedPurchases.sort((a, b) => b.dateObj - a.dateObj);
        setPurchases(unifiedPurchases);

        setProvidersList(
          Array.from(providerMap.values())
            .map(p => p.name)
            .sort((a, b) => a.localeCompare(b, 'es'))
        );
      } catch (err) {
        console.error('Error cargando historial de compras:', err);
      } finally {
        setLoading(false);
      }
    };

    fetchAllPurchases();
  }, []);

  // Lista dinámica de años disponibles (incluye el año actual y los años con compras)
  const availableYears = useMemo(() => {
    const yearsSet = new Set([currentYearPY]);
    purchases.forEach(p => {
      if (p.yearPY) yearsSet.add(p.yearPY);
    });
    return Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
  }, [purchases, currentYearPY]);

  // --- APLICAR FILTROS ---
  const filteredPurchases = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();

    return purchases.filter(p => {
      // 1. Filtro de período
      if (periodMode === 'month') {
        if (selectedYear !== 'all' && p.yearPY !== selectedYear) return false;
        if (selectedMonth !== 'all' && p.monthPY !== selectedMonth) return false;
      } else if (periodMode === 'year') {
        if (selectedYear !== 'all' && p.yearPY !== selectedYear) return false;
      } else if (periodMode === 'range') {
        if (dateStart && p.dateKeyPY < dateStart) return false;
        if (dateEnd && p.dateKeyPY > dateEnd) return false;
      }

      // 2. Filtro de proveedor
      if (providerFilter !== 'all') {
        if (p.supplier.toLowerCase() !== providerFilter.toLowerCase()) return false;
      }

      // 3. Buscador general (producto, categoría, SKU, proveedor, RUC, factura, usuario, notas)
      if (term) {
        const matchHeader =
          p.supplier.toLowerCase().includes(term) ||
          (p.supplierRuc || '').toLowerCase().includes(term) ||
          (p.invoiceNo || '').toLowerCase().includes(term) ||
          (p.registeredBy || '').toLowerCase().includes(term) ||
          (p.notes || '').toLowerCase().includes(term);

        const matchItem = p.items.some(it =>
          it.productName.toLowerCase().includes(term) ||
          (it.category || '').toLowerCase().includes(term) ||
          (it.sku || '').toLowerCase().includes(term)
        );

        if (!matchHeader && !matchItem) return false;
      }

      return true;
    });
  }, [purchases, periodMode, selectedMonth, selectedYear, dateStart, dateEnd, providerFilter, searchTerm]);

  // Líneas aplanadas para la vista "Por Producto Comprado" y el Excel detallado
  const flattenedItems = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    const rows = [];

    filteredPurchases.forEach(p => {
      const headerMatchesTerm = !term ||
        p.supplier.toLowerCase().includes(term) ||
        (p.supplierRuc || '').toLowerCase().includes(term) ||
        (p.invoiceNo || '').toLowerCase().includes(term) ||
        (p.registeredBy || '').toLowerCase().includes(term);

      p.items.forEach(it => {
        // Si el usuario buscó un producto específico (y el término no matchea el proveedor/factura),
        // en la vista por productos mostramos únicamente los productos que coinciden con la búsqueda
        if (term && !headerMatchesTerm) {
          const itemMatches =
            it.productName.toLowerCase().includes(term) ||
            (it.category || '').toLowerCase().includes(term) ||
            (it.sku || '').toLowerCase().includes(term);
          if (!itemMatches) return;
        }

        rows.push({
          ...it,
          purchaseId: p.id,
          dateObj: p.dateObj,
          dateKeyPY: p.dateKeyPY,
          supplier: p.supplier,
          supplierRuc: p.supplierRuc,
          invoiceNo: p.invoiceNo,
          registeredBy: p.registeredBy,
          notes: p.notes,
          sourceLabel: p.sourceLabel,
        });
      });
    });

    return rows;
  }, [filteredPurchases, searchTerm]);

  // Resetear página cuando cambian filtros o vista
  useEffect(() => {
    setCurrentPage(1);
  }, [periodMode, selectedMonth, selectedYear, dateStart, dateEnd, providerFilter, searchTerm, viewMode, itemsPerPage]);

  // --- MÉTRICAS KPI DEL PERÍODO FILTRADO ---
  const kpis = useMemo(() => {
    let totalAmount = 0;
    let totalUnits = 0;
    const distinctSuppliers = new Set();
    const distinctProducts = new Set();

    filteredPurchases.forEach(p => {
      totalAmount += p.effectiveTotal;
      totalUnits += p.totalUnits;
      distinctSuppliers.add(p.supplier.toLowerCase());
      p.items.forEach(it => distinctProducts.add(it.productName.toLowerCase()));
    });

    return {
      purchaseCount: filteredPurchases.length,
      supplierCount: distinctSuppliers.size,
      productCount: distinctProducts.size,
      totalUnits,
      totalAmount,
    };
  }, [filteredPurchases]);

  // Etiqueta legible del período activo
  const activePeriodLabel = useMemo(() => {
    if (periodMode === 'month') {
      const mObj = MONTH_NAMES.find(m => m.value === selectedMonth);
      const mLabel = mObj ? mObj.label : 'Todos los meses';
      const yLabel = selectedYear === 'all' ? 'Todos los años' : selectedYear;
      return `${mLabel} ${yLabel}`;
    }
    if (periodMode === 'year') {
      return selectedYear === 'all' ? 'Todos los años' : `Año ${selectedYear}`;
    }
    if (periodMode === 'range') {
      if (dateStart && dateEnd) {
        const [sy, sm, sd] = dateStart.split('-');
        const [ey, em, ed] = dateEnd.split('-');
        return `${sd}/${sm}/${sy} al ${ed}/${em}/${ey}`;
      }
      if (dateStart) return `Desde ${dateStart}`;
      if (dateEnd) return `Hasta ${dateEnd}`;
      return 'Rango de fechas';
    }
    return 'Historial completo';
  }, [periodMode, selectedMonth, selectedYear, dateStart, dateEnd]);

  // --- PAGINACIÓN ACTIVA ---
  const activeList = viewMode === 'entries' ? filteredPurchases : flattenedItems;
  const totalPages = Math.max(1, Math.ceil(activeList.length / itemsPerPage));
  const indexOfLast = currentPage * itemsPerPage;
  const indexOfFirst = indexOfLast - itemsPerPage;
  const currentRows = activeList.slice(indexOfFirst, indexOfLast);

  const toggleExpand = (id) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpandAllOnPage = () => {
    const pageIds = currentRows.map(r => r.id);
    const allOpen = pageIds.every(id => expandedIds.has(id));
    setExpandedIds(prev => {
      const next = new Set(prev);
      pageIds.forEach(id => {
        if (allOpen) next.delete(id);
        else next.add(id);
      });
      return next;
    });
  };

  const handleResetFilters = () => {
    setPeriodMode('all');
    setSelectedMonth(currentMonthPY);
    setSelectedYear(currentYearPY);
    setDateStart('');
    setDateEnd('');
    setProviderFilter('all');
    setSearchTerm('');
  };

  const hasActiveFilters =
    periodMode !== 'all' ||
    providerFilter !== 'all' ||
    searchTerm.trim() !== '';

  // --- EXPORTAR EXCEL MULTICAPA DETALLADO Y COLOREADO ---
  const handleExportExcel = () => {
    if (filteredPurchases.length === 0) return;

    const wb = XLSX.utils.book_new();
    const borderThin = {
      top: { style: 'thin', color: { rgb: 'E2E8F0' } },
      bottom: { style: 'thin', color: { rgb: 'E2E8F0' } },
      left: { style: 'thin', color: { rgb: 'E2E8F0' } },
      right: { style: 'thin', color: { rgb: 'E2E8F0' } },
    };

    const styleTitleBanner = (ws, titleText, subtitleText, colCount) => {
      ws['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: colCount - 1 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: colCount - 1 } },
      ];
      ws['A1'] = {
        t: 's',
        v: titleText,
        s: {
          fill: { fgColor: { rgb: '0F172A' } },
          font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 13 },
          alignment: { horizontal: 'left', vertical: 'center' },
        },
      };
      ws['A2'] = {
        t: 's',
        v: subtitleText,
        s: {
          fill: { fgColor: { rgb: 'ECFDF5' } },
          font: { bold: true, color: { rgb: '065F46' }, sz: 10 },
          alignment: { horizontal: 'left', vertical: 'center' },
        },
      };
    };

    const filterSummaryText =
      `Período: ${activePeriodLabel}   |   Proveedor: ${providerFilter === 'all' ? 'Todos' : providerFilter}` +
      (searchTerm.trim() ? `   |   Filtro búsqueda: "${searchTerm.trim()}"` : '') +
      `   |   Generado: ${formatDate(new Date())} ${formatTime(new Date())} hs`;

    // =========================================================================
    // HOJA 1: DETALLE DE PRODUCTOS COMPRADOS (LÍNEA POR LÍNEA)
    // =========================================================================
    const itemHeaders = [
      'Fecha',
      'Hora (24hs)',
      'Proveedor',
      'RUC Proveedor',
      'N° Factura',
      'Producto',
      'Categoría',
      'Código / SKU',
      'Cantidad',
      'Costo Unitario (₲)',
      'Subtotal Ítem (₲)',
      'Registrado Por',
      'Origen / Notas',
    ];

    let sumItemUnits = 0;
    let sumItemSubtotals = 0;

    const itemAoA = [
      [''],
      [''],
      [],
      itemHeaders,
    ];

    flattenedItems.forEach(it => {
      sumItemUnits += it.qty;
      sumItemSubtotals += it.subtotal;
      itemAoA.push([
        formatDate(it.dateObj),
        `${formatTime(it.dateObj)} hs`,
        it.supplier,
        it.supplierRuc || '-',
        it.invoiceNo || 'S/F',
        it.productName,
        it.category || '-',
        it.sku || '-',
        it.qty,
        Math.round(it.unitCost),
        Math.round(it.subtotal),
        it.registeredBy || '-',
        it.notes ? `${it.sourceLabel} — ${it.notes}` : it.sourceLabel,
      ]);
    });

    // Filas inferiores de resumen
    itemAoA.push([]);
    itemAoA.push(['', '', '', '', '', 'RESUMEN DEL PERÍODO FILTRADO', '', '', '', '', '', '', '']);
    itemAoA.push(['', '', '', '', '', 'TOTAL DE COMPRAS / FACTURAS', '', '', filteredPurchases.length, '', '', '', '']);
    itemAoA.push(['', '', '', '', '', 'TOTAL DE UNIDADES COMPRADAS', '', '', +sumItemUnits.toFixed(3), '', '', '', '']);
    itemAoA.push(['', '', '', '', '', 'VALOR TOTAL EN MERCADERÍA (₲)', '', '', '', '', Math.round(sumItemSubtotals), '', '']);
    itemAoA.push(['', '', '', '', '', 'INVERSIÓN TOTAL DE COMPRAS (₲)', '', '', '', '', Math.round(kpis.totalAmount), '', '']);

    const wsItems = XLSX.utils.aoa_to_sheet(itemAoA);
    styleTitleBanner(
      wsItems,
      'HISTORIAL DETALLADO DE COMPRAS POR PRODUCTO — BODEGA EL GRIFO',
      filterSummaryText,
      itemHeaders.length
    );

    wsItems['!cols'] = [
      { wch: 13 }, // Fecha
      { wch: 11 }, // Hora
      { wch: 26 }, // Proveedor
      { wch: 15 }, // RUC
      { wch: 16 }, // Factura
      { wch: 32 }, // Producto
      { wch: 18 }, // Categoría
      { wch: 16 }, // SKU
      { wch: 12 }, // Cantidad
      { wch: 18 }, // Costo Unit.
      { wch: 20 }, // Subtotal
      { wch: 18 }, // Registrado Por
      { wch: 30 }, // Notas
    ];

    // Pintar encabezado tabla (fila índice 3)
    for (let c = 0; c < itemHeaders.length; c++) {
      const ref = XLSX.utils.encode_cell({ r: 3, c });
      if (wsItems[ref]) {
        wsItems[ref].s = {
          fill: { fgColor: { rgb: '10B981' } },
          font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 10 },
          alignment: { horizontal: 'center', vertical: 'center' },
          border: borderThin,
        };
      }
    }

    // Pintar filas de datos
    const itemsStartRow = 4;
    const itemsEndRow = itemsStartRow + flattenedItems.length - 1;
    for (let r = itemsStartRow; r <= itemsEndRow; r++) {
      const isEven = (r - itemsStartRow) % 2 === 1;
      const rowBg = isEven ? 'F8FAFC' : 'FFFFFF';
      for (let c = 0; c < itemHeaders.length; c++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!wsItems[ref]) continue;
        const isNumCol = c === 8 || c === 9 || c === 10;
        wsItems[ref].s = {
          fill: { fgColor: { rgb: rowBg } },
          font: {
            sz: 10,
            bold: c === 5 || c === 10,
            color: { rgb: c === 10 ? '065F46' : c === 2 ? '1E3A8A' : '1E293B' },
          },
          alignment: {
            horizontal: isNumCol ? 'right' : (c <= 1 || c === 4 ? 'center' : 'left'),
            vertical: 'center',
          },
          border: borderThin,
          ...(c === 9 || c === 10 ? { numFmt: '#,##0' } : {}),
        };
      }
    }

    // Pintar bloque resumen inferior
    const summaryTitleRowIdx = itemsEndRow + 2;
    const summaryRowsMeta = [
      { r: summaryTitleRowIdx, bg: '0F172A', fg: 'FFFFFF' },
      { r: summaryTitleRowIdx + 1, bg: 'F1F5F9', fg: '0F172A' },
      { r: summaryTitleRowIdx + 2, bg: 'EFF6FF', fg: '1E40AF' },
      { r: summaryTitleRowIdx + 3, bg: 'ECFDF5', fg: '065F46' },
      { r: summaryTitleRowIdx + 4, bg: 'D1FAE5', fg: '064E3B' },
    ];
    summaryRowsMeta.forEach(({ r, bg, fg }) => {
      for (let c = 5; c <= 10; c++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!wsItems[ref]) wsItems[ref] = { t: 's', v: '' };
        wsItems[ref].s = {
          fill: { fgColor: { rgb: bg } },
          font: { bold: true, color: { rgb: fg }, sz: 10 },
          alignment: { horizontal: c >= 8 ? 'right' : 'left', vertical: 'center' },
          border: borderThin,
          ...(c === 10 && typeof wsItems[ref].v === 'number' ? { numFmt: '#,##0' } : {}),
        };
      }
    });

    XLSX.utils.book_append_sheet(wb, wsItems, 'Detalle por Producto');

    // =========================================================================
    // HOJA 2: RESUMEN POR FACTURA / COMPRA
    // =========================================================================
    const entryHeaders = [
      'Fecha',
      'Hora (24hs)',
      'Proveedor',
      'RUC Proveedor',
      'N° Factura',
      'Ítems Distintos',
      'Unidades Totales',
      'Detalle Resumido de Productos',
      'Valor Mercadería (₲)',
      'Pago de Caja (₲)',
      'Total Compra (₲)',
      'Registrado Por',
      'Observaciones',
    ];

    const entryAoA = [
      [''],
      [''],
      [],
      entryHeaders,
    ];

    let totalMercaderiaEntries = 0;
    let totalCajaEntries = 0;
    let totalEfectivoEntries = 0;

    filteredPurchases.forEach(p => {
      totalMercaderiaEntries += p.itemsSubtotal;
      totalCajaEntries += p.cashPaid || 0;
      totalEfectivoEntries += p.effectiveTotal;

      const resumenProds = p.items
        .map(i => `${i.qty}x ${i.productName}`)
        .join(', ');

      entryAoA.push([
        formatDate(p.dateObj),
        `${formatTime(p.dateObj)} hs`,
        p.supplier,
        p.supplierRuc || '-',
        p.invoiceNo || 'S/F',
        p.totalItems,
        +p.totalUnits.toFixed(3),
        resumenProds,
        Math.round(p.itemsSubtotal),
        p.cashPaid !== null ? Math.round(p.cashPaid) : 0,
        Math.round(p.effectiveTotal),
        p.registeredBy || '-',
        p.notes || '-',
      ]);
    });

    entryAoA.push([]);
    entryAoA.push([
      'TOTALES',
      '',
      `${kpis.supplierCount} proveedor(es)`,
      '',
      `${filteredPurchases.length} compra(s)`,
      '',
      +kpis.totalUnits.toFixed(3),
      '',
      Math.round(totalMercaderiaEntries),
      Math.round(totalCajaEntries),
      Math.round(totalEfectivoEntries),
      '',
      '',
    ]);

    const wsEntries = XLSX.utils.aoa_to_sheet(entryAoA);
    styleTitleBanner(
      wsEntries,
      'RESUMEN DE COMPRAS Y FACTURAS — BODEGA EL GRIFO',
      filterSummaryText,
      entryHeaders.length
    );

    wsEntries['!cols'] = [
      { wch: 13 },
      { wch: 11 },
      { wch: 26 },
      { wch: 15 },
      { wch: 16 },
      { wch: 14 },
      { wch: 15 },
      { wch: 46 },
      { wch: 20 },
      { wch: 18 },
      { wch: 20 },
      { wch: 18 },
      { wch: 26 },
    ];

    for (let c = 0; c < entryHeaders.length; c++) {
      const ref = XLSX.utils.encode_cell({ r: 3, c });
      if (wsEntries[ref]) {
        wsEntries[ref].s = {
          fill: { fgColor: { rgb: '1E40AF' } },
          font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 10 },
          alignment: { horizontal: 'center', vertical: 'center' },
          border: borderThin,
        };
      }
    }

    const eStart = 4;
    const eEnd = eStart + filteredPurchases.length - 1;
    for (let r = eStart; r <= eEnd; r++) {
      const rowBg = (r - eStart) % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
      for (let c = 0; c < entryHeaders.length; c++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!wsEntries[ref]) continue;
        const isMoney = c >= 8 && c <= 10;
        const isNum = isMoney || c === 5 || c === 6;
        wsEntries[ref].s = {
          fill: { fgColor: { rgb: rowBg } },
          font: {
            sz: 10,
            bold: c === 2 || c === 10,
            color: { rgb: c === 10 ? '065F46' : '1E293B' },
          },
          alignment: { horizontal: isNum ? 'right' : (c <= 1 || c === 4 ? 'center' : 'left'), vertical: 'center' },
          border: borderThin,
          ...(isMoney ? { numFmt: '#,##0' } : {}),
        };
      }
    }

    const eTotalRow = eEnd + 2;
    for (let c = 0; c < entryHeaders.length; c++) {
      const ref = XLSX.utils.encode_cell({ r: eTotalRow, c });
      if (!wsEntries[ref]) wsEntries[ref] = { t: 's', v: '' };
      const isMoney = c >= 8 && c <= 10;
      wsEntries[ref].s = {
        fill: { fgColor: { rgb: 'DBEAFE' } },
        font: { bold: true, color: { rgb: '1E3A8A' }, sz: 10 },
        alignment: { horizontal: isMoney || c === 6 ? 'right' : 'left', vertical: 'center' },
        border: borderThin,
        ...(isMoney ? { numFmt: '#,##0' } : {}),
      };
    }

    XLSX.utils.book_append_sheet(wb, wsEntries, 'Resumen por Factura');

    // =========================================================================
    // HOJA 3: RESUMEN POR PROVEEDOR
    // =========================================================================
    const byProv = new Map();
    filteredPurchases.forEach(p => {
      const key = p.supplier.toLowerCase();
      if (!byProv.has(key)) {
        byProv.set(key, {
          supplier: p.supplier,
          ruc: p.supplierRuc || '-',
          purchasesCount: 0,
          productsSet: new Set(),
          units: 0,
          totalAmount: 0,
          lastDate: p.dateObj,
        });
      }
      const agg = byProv.get(key);
      agg.purchasesCount += 1;
      agg.units += p.totalUnits;
      agg.totalAmount += p.effectiveTotal;
      if (p.dateObj > agg.lastDate) agg.lastDate = p.dateObj;
      p.items.forEach(i => agg.productsSet.add(i.productName.toLowerCase()));
    });

    const provRows = Array.from(byProv.values()).sort((a, b) => b.totalAmount - a.totalAmount);
    const provHeaders = [
      'Proveedor',
      'RUC',
      'Cant. Compras',
      'Productos Distintos',
      'Unidades Compradas',
      'Última Compra',
      'Total Comprado (₲)',
      '% Participación',
    ];

    const provAoA = [
      [''],
      [''],
      [],
      provHeaders,
    ];

    provRows.forEach(pr => {
      const pct = kpis.totalAmount > 0 ? ((pr.totalAmount / kpis.totalAmount) * 100).toFixed(1) + '%' : '0.0%';
      provAoA.push([
        pr.supplier,
        pr.ruc,
        pr.purchasesCount,
        pr.productsSet.size,
        +pr.units.toFixed(3),
        formatDate(pr.lastDate),
        Math.round(pr.totalAmount),
        pct,
      ]);
    });

    provAoA.push([]);
    provAoA.push([
      'TOTAL GENERAL',
      `${provRows.length} proveedor(es)`,
      filteredPurchases.length,
      kpis.productCount,
      +kpis.totalUnits.toFixed(3),
      '',
      Math.round(kpis.totalAmount),
      '100.0%',
    ]);

    const wsProvs = XLSX.utils.aoa_to_sheet(provAoA);
    styleTitleBanner(
      wsProvs,
      'RESUMEN DE COMPRAS AGRUPADO POR PROVEEDOR — BODEGA EL GRIFO',
      filterSummaryText,
      provHeaders.length
    );

    wsProvs['!cols'] = [
      { wch: 28 },
      { wch: 16 },
      { wch: 15 },
      { wch: 19 },
      { wch: 19 },
      { wch: 15 },
      { wch: 22 },
      { wch: 16 },
    ];

    for (let c = 0; c < provHeaders.length; c++) {
      const ref = XLSX.utils.encode_cell({ r: 3, c });
      if (wsProvs[ref]) {
        wsProvs[ref].s = {
          fill: { fgColor: { rgb: '0F766E' } },
          font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 10 },
          alignment: { horizontal: 'center', vertical: 'center' },
          border: borderThin,
        };
      }
    }

    const pStart = 4;
    const pEnd = pStart + provRows.length - 1;
    for (let r = pStart; r <= pEnd; r++) {
      const rowBg = (r - pStart) % 2 === 1 ? 'F0FDFA' : 'FFFFFF';
      for (let c = 0; c < provHeaders.length; c++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!wsProvs[ref]) continue;
        wsProvs[ref].s = {
          fill: { fgColor: { rgb: rowBg } },
          font: { sz: 10, bold: c === 0 || c === 6, color: { rgb: c === 6 ? '065F46' : '1E293B' } },
          alignment: { horizontal: c >= 2 && c !== 5 ? 'right' : (c === 5 ? 'center' : 'left'), vertical: 'center' },
          border: borderThin,
          ...(c === 6 ? { numFmt: '#,##0' } : {}),
        };
      }
    }

    const pTotalRow = pEnd + 2;
    for (let c = 0; c < provHeaders.length; c++) {
      const ref = XLSX.utils.encode_cell({ r: pTotalRow, c });
      if (!wsProvs[ref]) wsProvs[ref] = { t: 's', v: '' };
      wsProvs[ref].s = {
        fill: { fgColor: { rgb: 'CCFBF1' } },
        font: { bold: true, color: { rgb: '134E4A' }, sz: 10 },
        alignment: { horizontal: c >= 2 && c !== 5 ? 'right' : 'left', vertical: 'center' },
        border: borderThin,
        ...(c === 6 ? { numFmt: '#,##0' } : {}),
      };
    }

    XLSX.utils.book_append_sheet(wb, wsProvs, 'Resumen por Proveedor');

    const safePeriodSlug = activePeriodLabel
      .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]+/g, '_')
      .replace(/^_|_$/g, '');
    XLSX.writeFile(wb, `Historial_Compras_${safePeriodSlug || todayPY}.xlsx`);
  };

  return (
    <div className="max-w-7xl mx-auto pb-20">
      {/* CABECERA */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-6 gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2.5">
            <ShoppingBag className="text-emerald-600" size={26} />
            Historial de Compras
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Consultá todas las compras a proveedores por mes, año o fecha exacta, con desglose completo de productos y costos.
          </p>
        </div>

        <div className="flex items-center gap-2.5 w-full md:w-auto justify-end">
          <button
            onClick={handleExportExcel}
            disabled={filteredPurchases.length === 0}
            className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white px-4 py-2.5 rounded-xl font-bold text-sm flex items-center gap-2 shadow-sm transition-colors whitespace-nowrap"
            title="Descargar reporte detallado en Excel (3 hojas coloreadas)"
          >
            <FileSpreadsheet size={18} />
            Descargar Excel Detallado
          </button>
        </div>
      </div>

      {/* TARJETAS KPI DEL PERÍODO */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 flex items-start justify-between">
          <div>
            <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Compras ({activePeriodLabel})</p>
            <p className="text-2xl font-black text-gray-800 mt-1">{kpis.purchaseCount}</p>
            <p className="text-xs text-gray-500 mt-0.5">{kpis.supplierCount} proveedor(es) distinto(s)</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <FileText size={20} />
          </div>
        </div>

        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 flex items-start justify-between">
          <div>
            <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Mercadería Ingresada</p>
            <p className="text-2xl font-black text-gray-800 mt-1">
              {kpis.totalUnits.toLocaleString('es-PY', { maximumFractionDigits: 3 })} u.
            </p>
            <p className="text-xs text-gray-500 mt-0.5">{kpis.productCount} producto(s) distinto(s)</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <Package size={20} />
          </div>
        </div>

        <div className="bg-white rounded-xl border border-emerald-100 shadow-sm p-4 flex items-start justify-between">
          <div>
            <p className="text-[11px] font-bold text-emerald-600 uppercase tracking-wider">Total Comprado</p>
            <p className="text-2xl font-black text-emerald-700 mt-1">{g(kpis.totalAmount)}</p>
            <p className="text-xs text-gray-500 mt-0.5">Valor total del período filtrado</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <DollarSign size={20} />
          </div>
        </div>
      </div>

      {/* PANEL DE FILTROS (PERÍODO: TODOS / MES / AÑO / FECHA + PROVEEDOR + BUSCADOR) */}
      <div className="bg-white rounded-xl border border-gray-200/80 shadow-sm p-4 mb-6 space-y-4">
        {/* Fila 1: Selector de modo de período + controles dinámicos de Mes/Año/Fecha */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-gray-100">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-bold text-gray-500 uppercase tracking-wider mr-1.5 flex items-center gap-1">
              <Calendar size={14} className="text-emerald-600" /> Filtrar período:
            </span>
            {[
              { id: 'all', label: 'Todo el Historial' },
              { id: 'month', label: 'Por Mes' },
              { id: 'year', label: 'Por Año' },
              { id: 'range', label: 'Por Fecha / Rango' },
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPeriodMode(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  periodMode === tab.id
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Controles según el modo elegido */}
          <div className="flex flex-wrap items-center gap-2">
            {periodMode === 'month' && (
              <>
                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-semibold text-gray-500">Mes:</label>
                  <select
                    value={selectedMonth}
                    onChange={e => setSelectedMonth(e.target.value)}
                    className="px-3 py-1.5 bg-emerald-50/50 border border-emerald-200 rounded-lg text-sm font-bold text-emerald-900 focus:outline-none focus:border-emerald-500"
                  >
                    {MONTH_NAMES.map(m => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                    <option value="all">Todos los meses</option>
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-semibold text-gray-500">Año:</label>
                  <select
                    value={selectedYear}
                    onChange={e => setSelectedYear(e.target.value)}
                    className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm font-semibold text-gray-700 focus:outline-none focus:border-emerald-500"
                  >
                    {availableYears.map(y => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                    <option value="all">Todos los años</option>
                  </select>
                </div>
              </>
            )}

            {periodMode === 'year' && (
              <div className="flex items-center gap-1.5">
                <label className="text-xs font-semibold text-gray-500">Año:</label>
                <select
                  value={selectedYear}
                  onChange={e => setSelectedYear(e.target.value)}
                  className="px-3.5 py-1.5 bg-emerald-50/50 border border-emerald-200 rounded-lg text-sm font-bold text-emerald-900 focus:outline-none focus:border-emerald-500"
                >
                  {availableYears.map(y => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
            )}

            {periodMode === 'range' && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-semibold text-gray-500">Desde:</label>
                  <input
                    type="date"
                    value={dateStart}
                    onChange={e => setDateStart(e.target.value)}
                    className="px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs font-semibold text-gray-700 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-semibold text-gray-500">Hasta:</label>
                  <input
                    type="date"
                    value={dateEnd}
                    onChange={e => setDateEnd(e.target.value)}
                    className="px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs font-semibold text-gray-700 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => { setDateStart(todayPY); setDateEnd(todayPY); }}
                  className="px-2.5 py-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 rounded-lg text-xs font-bold transition-colors"
                >
                  Hoy
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Fila 2: Proveedor + Buscador + Modo de Vista + Limpiar */}
        <div className="flex flex-col lg:flex-row items-stretch lg:items-end gap-3">
          {/* Selector de Proveedor */}
          <div className="flex flex-col sm:w-64">
            <label className="text-[11px] font-bold text-gray-500 uppercase mb-1 ml-0.5">Proveedor</label>
            <div className="relative">
              <Truck size={15} className="absolute left-3 top-2.5 text-gray-400 pointer-events-none" />
              <select
                value={providerFilter}
                onChange={e => setProviderFilter(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm text-gray-700 focus:outline-none focus:border-emerald-500 focus:bg-white"
              >
                <option value="all">Todos los proveedores</option>
                {providersList.map((prov, idx) => (
                  <option key={idx} value={prov}>{prov}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Buscador por texto */}
          <div className="flex flex-col flex-1">
            <label className="text-[11px] font-bold text-gray-500 uppercase mb-1 ml-0.5">Buscar</label>
            <div className="relative">
              <Search size={16} className="absolute left-3 top-2.5 text-gray-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Buscar por producto, proveedor, RUC, N° de factura o categoría..."
                className="w-full pl-9 pr-4 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-emerald-500 focus:bg-white"
              />
            </div>
          </div>

          {/* Selector de Vista */}
          <div className="flex flex-col">
            <label className="text-[11px] font-bold text-gray-500 uppercase mb-1 ml-0.5">Modo de vista</label>
            <div className="inline-flex rounded-lg border border-gray-200 p-0.5 bg-gray-50">
              <button
                type="button"
                onClick={() => setViewMode('entries')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all ${
                  viewMode === 'entries'
                    ? 'bg-white text-emerald-700 shadow-xs border border-gray-200/80'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <Layers size={14} /> Por Compra ({filteredPurchases.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('items')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all ${
                  viewMode === 'items'
                    ? 'bg-white text-emerald-700 shadow-xs border border-gray-200/80'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <List size={14} /> Por Producto ({flattenedItems.length})
              </button>
            </div>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-3 py-2 rounded-lg border border-gray-200 text-xs font-bold text-gray-600 hover:bg-gray-100 flex items-center justify-center gap-1.5 transition-colors shrink-0"
              title="Restablecer todos los filtros"
            >
              <RotateCcw size={14} /> Limpiar
            </button>
          )}
        </div>
      </div>

      {/* CONTENIDO PRINCIPAL */}
      {loading ? (
        <div className="bg-white rounded-xl border border-gray-100 p-16 text-center">
          <div className="animate-spin rounded-full h-9 w-9 border-b-2 border-emerald-600 mx-auto mb-3" />
          <p className="text-sm text-gray-500">Cargando historial de compras...</p>
        </div>
      ) : activeList.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-16 text-center text-gray-400">
          <ShoppingBag size={40} className="mx-auto mb-3 opacity-25 text-emerald-600" />
          <p className="font-bold text-gray-600 text-sm">No se encontraron compras en {activePeriodLabel}</p>
          <p className="text-xs text-gray-400 mt-1">Probá cambiando el mes, año, proveedor o término de búsqueda.</p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          {viewMode === 'entries' ? (
            /* ── VISTA 1: AGRUPADA POR COMPRA / FACTURA (DESPLEGABLE) ── */
            <>
              <div className="px-5 py-2.5 bg-slate-50 border-b border-gray-200 flex justify-between items-center text-xs text-gray-500">
                <span>Hacé clic en cualquier compra para ver el desglose completo de productos, cantidades y costos.</span>
                <button
                  type="button"
                  onClick={toggleExpandAllOnPage}
                  className="font-bold text-emerald-700 hover:text-emerald-800 hover:underline"
                >
                  {currentRows.every(r => expandedIds.has(r.id)) ? 'Contraer página' : 'Desplegar página'}
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-primary text-white text-xs uppercase font-bold tracking-wider">
                    <tr>
                      <th className="px-5 py-3.5">Fecha y Hora</th>
                      <th className="px-5 py-3.5">Proveedor</th>
                      <th className="px-4 py-3.5">Factura</th>
                      <th className="px-4 py-3.5 text-center">Productos</th>
                      <th className="px-4 py-3.5 hidden md:table-cell">Registrado Por</th>
                      <th className="px-5 py-3.5 text-right">Total Compra</th>
                      <th className="px-4 py-3.5 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {currentRows.map(entry => {
                      const isOpen = expandedIds.has(entry.id);
                      const lowerTerm = searchTerm.trim().toLowerCase();

                      return (
                        <React.Fragment key={entry.id}>
                          <tr
                            onClick={() => toggleExpand(entry.id)}
                            className={`cursor-pointer transition-colors ${
                              isOpen ? 'bg-emerald-50/40' : 'hover:bg-gray-50'
                            }`}
                          >
                            <td className="px-5 py-4 whitespace-nowrap">
                              <div className="font-bold text-gray-800">{formatDate(entry.dateObj)}</div>
                              <div className="text-xs text-gray-400 flex items-center gap-1 mt-0.5">
                                <Clock size={11} /> {formatTime(entry.dateObj)} hs
                              </div>
                            </td>

                            <td className="px-5 py-4">
                              <div className="font-bold text-gray-800 flex items-center gap-1.5">
                                <Truck size={14} className="text-blue-600 shrink-0" />
                                <span>{entry.supplier}</span>
                              </div>
                              {entry.supplierRuc && (
                                <div className="text-[11px] text-gray-400 font-mono mt-0.5">
                                  RUC: {entry.supplierRuc}
                                </div>
                              )}
                            </td>

                            <td className="px-4 py-4 whitespace-nowrap">
                              {entry.invoiceNo ? (
                                <span className="px-2.5 py-1 bg-slate-100 border border-slate-200 rounded-md font-mono text-xs font-bold text-slate-700">
                                  {entry.invoiceNo}
                                </span>
                              ) : (
                                <span className="text-xs text-gray-400 italic">Sin factura</span>
                              )}
                            </td>

                            <td className="px-4 py-4 text-center whitespace-nowrap">
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-bold">
                                {entry.totalItems} {entry.totalItems === 1 ? 'ítem' : 'ítems'} ·{' '}
                                {entry.totalUnits.toLocaleString('es-PY', { maximumFractionDigits: 3 })} u.
                              </span>
                            </td>

                            <td className="px-4 py-4 hidden md:table-cell text-xs text-gray-600">
                              <div className="flex items-center gap-1.5">
                                <User size={13} className="text-gray-400" />
                                <span className="font-medium">{entry.registeredBy}</span>
                              </div>
                              {entry.sourceType === 'manual_log' && (
                                <span className="inline-block mt-0.5 text-[10px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.2 rounded">
                                  {entry.sourceLabel}
                                </span>
                              )}
                            </td>

                            <td className="px-5 py-4 text-right whitespace-nowrap">
                              <div className="font-black text-emerald-700 text-sm">
                                {g(entry.effectiveTotal)}
                              </div>
                              {entry.cashPaid !== null && entry.cashPaid > 0 ? (
                                <div className="text-[10px] text-blue-600 font-semibold">
                                  Pagado de caja
                                </div>
                              ) : (
                                <div className="text-[10px] text-gray-400">
                                  Valor mercadería
                                </div>
                              )}
                            </td>

                            <td className="px-4 py-4 text-center text-gray-400">
                              {isOpen ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
                            </td>
                          </tr>

                          {isOpen && (
                            <tr>
                              <td colSpan={7} className="p-0 bg-slate-50/90 border-b border-emerald-100">
                                <div className="px-6 py-4">
                                  {entry.notes && (
                                    <div className="mb-3 px-3 py-2 bg-amber-50/70 border border-amber-200/70 rounded-lg text-xs text-amber-900">
                                      <strong>Observación:</strong> {entry.notes}
                                    </div>
                                  )}

                                  <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-xs">
                                    <table className="w-full text-xs">
                                      <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] font-bold tracking-wider">
                                        <tr>
                                          <th className="px-4 py-2.5 text-left">Producto</th>
                                          <th className="px-4 py-2.5 text-left hidden sm:table-cell">Categoría</th>
                                          <th className="px-4 py-2.5 text-left hidden md:table-cell">SKU / Código</th>
                                          <th className="px-4 py-2.5 text-right">Cantidad</th>
                                          <th className="px-4 py-2.5 text-right">Costo Unit.</th>
                                          <th className="px-4 py-2.5 text-right">Subtotal</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-gray-100">
                                        {entry.items.map(it => {
                                          const highlighted =
                                            lowerTerm &&
                                            (it.productName.toLowerCase().includes(lowerTerm) ||
                                              (it.sku || '').toLowerCase().includes(lowerTerm));
                                          return (
                                            <tr
                                              key={it.lineId}
                                              className={highlighted ? 'bg-yellow-50/80' : 'hover:bg-slate-50/60'}
                                            >
                                              <td className="px-4 py-2.5 font-bold text-gray-800">
                                                {it.productName}
                                              </td>
                                              <td className="px-4 py-2.5 text-gray-500 hidden sm:table-cell">
                                                {it.category}
                                              </td>
                                              <td className="px-4 py-2.5 font-mono text-gray-400 hidden md:table-cell">
                                                {it.sku || '—'}
                                              </td>
                                              <td className="px-4 py-2.5 text-right font-black text-emerald-700">
                                                +{it.qty.toLocaleString('es-PY', { maximumFractionDigits: 3 })}
                                              </td>
                                              <td className="px-4 py-2.5 text-right text-gray-600">
                                                {g(it.unitCost)}
                                              </td>
                                              <td className="px-4 py-2.5 text-right font-bold text-gray-800">
                                                {g(it.subtotal)}
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                      <tfoot className="bg-slate-50 border-t border-gray-200 font-bold text-xs">
                                        <tr>
                                          <td colSpan={3} className="px-4 py-2.5 text-right text-gray-600 hidden md:table-cell">
                                            Subtotal Mercadería:
                                          </td>
                                          <td colSpan={2} className="px-4 py-2.5 text-right text-gray-600 md:hidden">
                                            Subtotal:
                                          </td>
                                          <td className="px-4 py-2.5 text-right text-emerald-700">
                                            {entry.totalUnits.toLocaleString('es-PY', { maximumFractionDigits: 3 })} u.
                                          </td>
                                          <td />
                                          <td className="px-4 py-2.5 text-right text-emerald-800 font-black">
                                            {g(entry.itemsSubtotal)}
                                          </td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            /* ── VISTA 2: DETALLADA POR PRODUCTO COMPRADO (PLANA) ── */
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-primary text-white text-xs uppercase font-bold tracking-wider">
                  <tr>
                    <th className="px-4 py-3.5">Fecha y Hora</th>
                    <th className="px-4 py-3.5">Producto</th>
                    <th className="px-4 py-3.5 hidden md:table-cell">Categoría</th>
                    <th className="px-4 py-3.5">Proveedor</th>
                    <th className="px-4 py-3.5 hidden lg:table-cell">Factura</th>
                    <th className="px-4 py-3.5 text-right">Cant.</th>
                    <th className="px-4 py-3.5 text-right">Costo Unit.</th>
                    <th className="px-5 py-3.5 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {currentRows.map(row => (
                    <tr key={row.lineId} className="hover:bg-gray-50 transition-colors">
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="font-semibold text-gray-800 text-xs">{formatDate(row.dateObj)}</div>
                        <div className="text-[11px] text-gray-400">{formatTime(row.dateObj)} hs</div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-bold text-gray-800">{row.productName}</div>
                        {row.sku && <div className="text-[11px] text-gray-400 font-mono">{row.sku}</div>}
                      </td>
                      <td className="px-4 py-3.5 hidden md:table-cell">
                        <span className="px-2 py-0.5 bg-gray-100 rounded-full text-xs text-gray-600 font-medium">
                          {row.category}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-100 px-2.5 py-1 rounded-full">
                          <Truck size={12} className="shrink-0" />
                          {row.supplier}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 hidden lg:table-cell font-mono text-xs text-gray-600">
                        {row.invoiceNo || <span className="text-gray-400 italic font-sans">S/F</span>}
                      </td>
                      <td className="px-4 py-3.5 text-right font-black text-emerald-700 whitespace-nowrap">
                        +{row.qty.toLocaleString('es-PY', { maximumFractionDigits: 3 })}
                      </td>
                      <td className="px-4 py-3.5 text-right text-gray-600 whitespace-nowrap">
                        {g(row.unitCost)}
                      </td>
                      <td className="px-5 py-3.5 text-right font-black text-gray-800 whitespace-nowrap">
                        {g(row.subtotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* PAGINADOR */}
          <div className="border-t border-gray-100 bg-white px-5 py-3 flex flex-col sm:flex-row justify-between items-center gap-3">
            <p className="text-xs text-gray-400 whitespace-nowrap">
              Mostrando <span className="font-semibold text-gray-600">{indexOfFirst + 1}</span>–
              <span className="font-semibold text-gray-600">{Math.min(indexOfLast, activeList.length)}</span> de{' '}
              <span className="font-semibold text-gray-600">{activeList.length}</span>{' '}
              {viewMode === 'entries' ? 'compras' : 'productos comprados'}
            </p>

            <div className="flex items-center gap-1 flex-wrap justify-center">
              <button
                type="button"
                onClick={() => setCurrentPage(1)}
                disabled={currentPage === 1}
                className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary disabled:opacity-30 disabled:cursor-not-allowed transition-all"
              >
                <ChevronsLeft size={14} />
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary disabled:opacity-30 disabled:cursor-not-allowed transition-all"
              >
                <ChevronLeft size={14} />
              </button>

              {Array.from({ length: totalPages }, (_, i) => i + 1)
                .filter(p => p === 1 || p === totalPages || (p >= currentPage - 1 && p <= currentPage + 1))
                .reduce((acc, p, idx, arr) => {
                  if (idx > 0 && p - arr[idx - 1] > 1) acc.push('...');
                  acc.push(p);
                  return acc;
                }, [])
                .map((item, idx) =>
                  item === '...' ? (
                    <span key={`el-${idx}`} className="w-8 h-8 flex items-center justify-center text-gray-400 text-sm">…</span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setCurrentPage(item)}
                      className={`w-8 h-8 flex items-center justify-center rounded-lg text-sm font-medium transition-all border ${
                        currentPage === item
                          ? 'bg-primary text-white border-primary shadow-sm'
                          : 'bg-white border-gray-200 text-gray-600 hover:bg-green-50 hover:text-primary'
                      }`}
                    >
                      {item}
                    </button>
                  )
                )}

              <button
                type="button"
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary disabled:opacity-30 disabled:cursor-not-allowed transition-all"
              >
                <ChevronRight size={14} />
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage(totalPages)}
                disabled={currentPage === totalPages}
                className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary disabled:opacity-30 disabled:cursor-not-allowed transition-all"
              >
                <ChevronsRight size={14} />
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs text-gray-500">
              <span>Filas:</span>
              <select
                value={itemsPerPage}
                onChange={e => setItemsPerPage(Number(e.target.value))}
                className="h-8 border border-gray-200 rounded-lg bg-white px-2 text-sm text-gray-700 focus:outline-none focus:border-primary"
              >
                <option value={10}>10</option>
                <option value={15}>15</option>
                <option value={30}>30</option>
                <option value={50}>50</option>
              </select>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
