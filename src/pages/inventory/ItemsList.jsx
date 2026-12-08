import { sileo } from 'sileo';
import ConfirmModal from '../../components/ui/ConfirmModal';
import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Plus, Search, PackageOpen, Edit, Trash2, ChevronDown, ChevronRight, ChevronLeft, ChevronsLeft, ChevronsRight, ArrowUpAZ, ArrowDownAZ, Truck } from 'lucide-react';
import { collection, getDocs, deleteDoc, doc } from "firebase/firestore";
import { db } from '../../firebase/config';
import ReporteExcel from '../../components/products/ReporteExcel';
import { useAuth } from '../../context/AuthContext';

export default function ItemsList() {
  const navigate = useNavigate();
  const location = useLocation();
  const { userData } = useAuth();
  const isSummarized = userData?.role === 'cashier' && userData?.canManageInventorySummarized;
  
  // --- ESTADOS DE DATOS ---
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [providersList, setProvidersList] = useState([]);
  const [loading, setLoading] = useState(true);

  // --- ESTADOS DE FILTROS ---
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [providerFilter, setProviderFilter] = useState("all");
  const [stockFilter, setStockFilter] = useState("all");
  const [sortOrder, setSortOrder] = useState("asc"); // 'asc' = A→Z, 'desc' = Z→A

  // --- PAGINACIÓN ---
  const [currentPage, setCurrentPage] = useState(() => {
    if (location.state?.page) {
      return Number(location.state.page);
    }
    const savedPage = sessionStorage.getItem('itemsList_currentPage');
    return savedPage ? Number(savedPage) : 1;
  });
  const [itemsPerPage, setItemsPerPage] = useState(10);
  
  const [expandedRows, setExpandedRows] = useState(new Set());
  const [confirmModal, setConfirmModal] = useState(null);

  // Ref para saltar el reset de página en el primer render
  // (evita pisar el valor de location.state al volver de editar)
  const isFirstRender = useRef(true);

  // 1. CARGA INICIAL
  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);

        const [prodSnap, catSnap] = await Promise.all([
          getDocs(collection(db, "products")),
          getDocs(collection(db, "categories")),
        ]);

        let productsData = prodSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        const dbCategories = catSnap.docs.map(doc => doc.data().name).sort();
        setCategories(dbCategories);

        if (!isSummarized) {
          try {
            const [provSnap, entriesSnap, batchesSnap, logsSnap] = await Promise.all([
              getDocs(collection(db, "providers")),
              getDocs(collection(db, "stock_entries")),
              getDocs(collection(db, "inventory_batches")),
              getDocs(collection(db, "inventory_logs")),
            ]);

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

            // Mapa canónico de nombres de proveedores registrados
            const canonicalProviders = new Map();
            provSnap.docs.forEach(d => {
              const raw = (d.data().name || '').trim();
              if (raw) canonicalProviders.set(raw.toLowerCase(), raw);
            });

            // Índice auxiliar por nombre de producto por si algún registro viejo no tenía productId
            const productIdByName = new Map();
            productsData.forEach(p => {
              if (p.name) productIdByName.set(p.name.trim().toLowerCase(), p.id);
            });

            const resolveProductId = (pid, pName) => {
              if (pid && productsData.some(p => p.id === pid)) return pid;
              if (!pName) return null;
              const baseName = pName.split(' / ')[0].trim().toLowerCase();
              return productIdByName.get(pName.trim().toLowerCase()) || productIdByName.get(baseName) || null;
            };

            const toMillis = (d) => {
              if (!d) return 0;
              const dt = d?.toDate ? d.toDate() : new Date(d);
              return isNaN(dt.getTime()) ? 0 : dt.getTime();
            };

            // productId -> Array<{ supplier, ts }>
            const recordsByProd = new Map();
            const addSupplierRecord = (pid, rawSupplier, dateVal, requireKnownOrEntry = false, hasEntryId = false) => {
              if (!pid || !rawSupplier) return;
              const clean = String(rawSupplier).trim();
              const lower = clean.toLowerCase();
              if (NON_PROVIDER_LABELS.has(lower)) return;
              if (requireKnownOrEntry && !hasEntryId && !canonicalProviders.has(lower)) return;

              const display = canonicalProviders.get(lower) || clean;
              if (!canonicalProviders.has(lower)) {
                canonicalProviders.set(lower, display);
              }
              if (!recordsByProd.has(pid)) recordsByProd.set(pid, []);
              recordsByProd.get(pid).push({ supplier: display, lower, ts: toMillis(dateVal) });
            };

            // A) Compras registradas en Entrada Mercadería (stock_entries)
            entriesSnap.docs.forEach(d => {
              const entry = d.data();
              const sup = entry.supplier;
              if (!sup) return;
              (entry.items || []).forEach(it => {
                const pid = resolveProductId(it.productId, it.productName);
                addSupplierRecord(pid, sup, entry.date);
              });
            });

            // B) Lotes FIFO de compras (inventory_batches)
            batchesSnap.docs.forEach(d => {
              const b = d.data();
              if (b.isInitialStock || !b.supplier) return;
              const pid = resolveProductId(b.productId, b.productName);
              addSupplierRecord(pid, b.supplier, b.entryDate, true, Boolean(b.stockEntryId));
            });

            // C) Movimientos con proveedor explícito (inventory_logs)
            logsSnap.docs.forEach(d => {
              const l = d.data();
              const sup = l.supplierName || l.supplier;
              if (!sup) return;
              const pid = resolveProductId(l.productId, l.variantName);
              addSupplierRecord(pid, sup, l.date);
            });

            // Enriquecer cada producto con sus proveedores ordenados del más reciente al más antiguo
            productsData = productsData.map(p => {
              const recs = (recordsByProd.get(p.id) || []).sort((a, b) => b.ts - a.ts);
              const seen = new Set();
              const suppliers = [];
              recs.forEach(r => {
                if (!seen.has(r.lower)) {
                  seen.add(r.lower);
                  suppliers.push(r.supplier);
                }
              });
              return {
                ...p,
                suppliers,
                lastSupplier: suppliers[0] || '',
              };
            });

            setProvidersList(
              Array.from(canonicalProviders.values()).sort((a, b) => a.localeCompare(b, 'es'))
            );
          } catch (supErr) {
            console.warn("No se pudieron cargar proveedores asociados:", supErr);
          }
        }

        setProducts(productsData);
      } catch (error) {
        console.error("Error al cargar:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [isSummarized]);

  const handleDelete = (id, name) => {
    setConfirmModal({
      title: `¿Eliminar "${name}"?`,
      description: 'Esta acción no se puede deshacer. El producto será eliminado permanentemente.',
      confirmText: 'Sí, eliminar',
      variant: 'danger',
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, "products", id));
          setProducts(products.filter(product => product.id !== id));
          sileo.success({ title: 'Producto eliminado correctamente.' });
        } catch (error) {
          console.error("Error al eliminar:", error);
          sileo.error({ title: 'Error al eliminar el producto.' });
        }
      },
    });
  };

  const toggleRow = (id) => {
    const newExpanded = new Set(expandedRows);
    if (newExpanded.has(id)) newExpanded.delete(id);
    else newExpanded.add(id);
    setExpandedRows(newExpanded);
  };

  // --- FILTRADO Y ORDENAMIENTO ---
  const getFilteredProducts = () => {
    const filtered = products.filter(product => {
      // 1. Filtro Texto (nombre, código SKU o proveedor)
      const lowerSearch = searchTerm.toLowerCase();
      const matchesSearch =
        product.name.toLowerCase().includes(lowerSearch) ||
        (product.sku && product.sku.toLowerCase().includes(lowerSearch)) ||
        (!isSummarized && (product.suppliers || []).some(s => s.toLowerCase().includes(lowerSearch)));

      // 2. Filtro Categoría
      const matchesCategory = categoryFilter === "all" || product.category === categoryFilter;

      // 2.5. Filtro Proveedor
      let matchesProvider = true;
      if (!isSummarized && providerFilter !== "all") {
        if (providerFilter === "__none__") {
          matchesProvider = !product.suppliers || product.suppliers.length === 0;
        } else {
          matchesProvider = (product.suppliers || []).some(
            s => s.toLowerCase() === providerFilter.toLowerCase()
          );
        }
      }

      // 3. Filtro Stock
      let matchesStock = true;
      if (stockFilter !== "all") {
        if (product.variants?.length > 0) {
           const someVariantLow = product.variants.some(v => (v.stock || 0) <= (v.low_stock || 5));
           const someVariantOut = product.variants.some(v => (v.stock || 0) <= 0);
           if (stockFilter === "low") matchesStock = someVariantLow;
           if (stockFilter === "out") matchesStock = someVariantOut;
        } else {
           let stock = product.current_stock || 0;
           let low = product.low_stock || 0;
           if (stockFilter === "low") matchesStock = stock <= low;
           if (stockFilter === "out") matchesStock = stock <= 0;
        }
      }
      return matchesSearch && matchesCategory && matchesProvider && matchesStock;
    });

    // Ordenamiento alfabético
    return filtered.sort((a, b) => {
      const nameA = a.name.toLowerCase();
      const nameB = b.name.toLowerCase();
      if (sortOrder === "asc") return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
      return nameA > nameB ? -1 : nameA < nameB ? 1 : 0;
    });
  };

  const filteredProducts = getFilteredProducts();

  // Paginación
  const totalPages = Math.ceil(filteredProducts.length / itemsPerPage);
  const indexOfLastItem = currentPage * itemsPerPage;
  const indexOfFirstItem = indexOfLastItem - itemsPerPage;
  const currentItems = filteredProducts.slice(indexOfFirstItem, indexOfLastItem);

  useEffect(() => {
    sessionStorage.setItem('itemsList_currentPage', currentPage);
  }, [currentPage]);

  useEffect(() => {
    if (totalPages > 0 && currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [totalPages, currentPage]);

  const goToPreviousPage = () => setCurrentPage(prev => Math.max(prev - 1, 1));
  const goToNextPage = () => setCurrentPage(prev => Math.min(prev + 1, totalPages));
  
  const calculateMargin = (price, cost) => {
    const p = parseFloat(price) || 0;
    const c = parseFloat(cost) || 0;
    if (p <= 0) return null;
    return ((p - c) / p) * 100;
  };

  const renderMargin = (price, cost) => {
    const margin = calculateMargin(price, cost);
    if (margin === null) return <span className="text-gray-400">-</span>;
    const colorClass = margin <= 0
      ? 'text-red-600 font-black bg-red-50 px-2 py-1 rounded'
      : margin < 20
        ? 'text-amber-600 font-bold'
        : 'text-green-600 font-bold';
    return <span className={colorClass}>{margin.toFixed(1)}%</span>;
  };

  const calculateTotalStock = (product) => {
    if (product.variants && product.variants.length > 0) {
      const total = product.variants.reduce((acc, curr) => acc + (parseInt(curr.stock) || 0), 0);
      return <span className="text-blue-600 font-medium">{total} (Var)</span>;
    }
    const stock = parseInt(product.current_stock) || 0;
    const min = parseInt(product.low_stock) || 0;

    if (stock <= 0) return <span className="text-red-600 font-black bg-red-50 px-2 py-1 rounded inline-block whitespace-nowrap">({stock}) Sin Stock</span>;
    else if (stock <= min) return <span className="text-red-500 font-bold">{stock}</span>;
    else return <span className="text-gray-800 font-medium">{stock}</span>;
  };

  return (
    <div className="max-w-7xl mx-auto pb-20">
      {/* Modal de confirmación */}
      {confirmModal && (
        <ConfirmModal {...confirmModal} onClose={() => setConfirmModal(null)} />
      )}

      
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-800">Inventario</h1>
        <p className="text-gray-500 text-sm mt-1">{filteredProducts.length} productos encontrados</p>
      </div>
        
      <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 mb-6 bg-white p-4 rounded-lg shadow-sm border border-gray-100">
        <div className="flex flex-col md:flex-row gap-4 w-full xl:w-auto">
          
          {/* FILTRO CATEGORÍA */}
          <div className="flex flex-col">
            <label className="text-xs font-semibold text-gray-500 mb-1 ml-1">Categoría</label>
            <select 
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-primary bg-white min-w-[170px]"
            >
              <option value="all">Todas las categorías</option>
              {categories.map((cat, index) => (
                <option key={index} value={cat}>{cat}</option>
              ))}
            </select>
          </div>

          {/* FILTRO PROVEEDOR */}
          {!isSummarized && (
            <div className="flex flex-col">
              <label className="text-xs font-semibold text-gray-500 mb-1 ml-1">Proveedor</label>
              <select
                value={providerFilter}
                onChange={(e) => {
                  setProviderFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-primary bg-white min-w-[185px]"
              >
                <option value="all">Todos los proveedores</option>
                {providersList.map((prov, idx) => (
                  <option key={idx} value={prov}>{prov}</option>
                ))}
                <option value="__none__">Sin proveedor registrado</option>
              </select>
            </div>
          )}

          <div className="flex flex-col">
            <label className="text-xs font-semibold text-gray-500 mb-1 ml-1">Alerta de inventario</label>
            <select 
              value={stockFilter}
              onChange={(e) => {
                setStockFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-primary bg-white min-w-[185px]"
            >
              <option value="all">Todos los artículos</option>
              <option value="low">Inventario bajo</option>
              <option value="out">No disponible en inventario</option>
            </select>
          </div>

          <div className="flex flex-col flex-1">
             <label className="text-xs font-semibold text-gray-500 mb-1 ml-1">Buscar</label>
             <div className="relative">
              <Search className="absolute left-3 top-2.5 text-gray-400" size={18} />
              <input 
                type="text" 
                placeholder={isSummarized ? "Buscar producto..." : "Buscar producto, código o proveedor..."} 
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary text-sm"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 mt-4 xl:mt-0 w-full xl:w-auto">
            {!isSummarized && <ReporteExcel products={filteredProducts} />}
            {!isSummarized && (
              <button 
                  onClick={() => navigate('/productos/nuevo')}
                  className="bg-primary hover:bg-green-500 text-white px-6 py-3 rounded-lg flex items-center gap-2 shadow-sm transition-colors justify-center font-medium"
              >
                  <Plus size={20} /> Nuevo
              </button>
            )}
        </div>
      </div>

      {loading ? (
        <div className="text-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto"></div></div>
      ) : (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden flex flex-col">
          {filteredProducts.length === 0 ? (
            <div className="text-center py-16 px-4">
              <PackageOpen size={32} className="text-gray-400 mx-auto mb-4" />
              <p className="text-gray-500">No se encontraron productos con estos filtros.</p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-primary text-white text-xs uppercase font-bold tracking-wider shadow-sm">
                    <tr>
                      <th className="w-10 px-4 py-4 border-b border-green-600 rounded-tl-lg"></th>
                      <th className="px-2 py-4 w-12 text-center border-b border-green-600 hidden md:table-cell">
                        <button
                          onClick={() => {
                            setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
                            setCurrentPage(1);
                          }}
                          title={sortOrder === 'asc' ? 'Orden A → Z (click para invertir)' : 'Orden Z → A (click para invertir)'}
                          className="flex items-center justify-center gap-1 text-white hover:text-green-100 transition-colors mx-auto"
                        >
                          {sortOrder === 'asc'
                            ? <ArrowUpAZ size={18} className="text-white animate-pulse" />
                            : <ArrowDownAZ size={18} className="text-white animate-pulse" />
                          }
                        </button>
                      </th>
                      <th className="px-6 py-4 border-b border-green-600">Producto</th>
                      <th className="px-6 py-4 border-b border-green-600 hidden sm:table-cell">Categoría</th>
                      {!isSummarized && <th className="px-4 py-4 border-b border-green-600 hidden lg:table-cell">Proveedor</th>}
                      {!isSummarized && <th className="px-6 py-4 border-b border-green-600">Precio</th>}
                      {!isSummarized && <th className="px-6 py-4 border-b border-green-600 hidden md:table-cell">Coste</th>}
                      {!isSummarized && <th className="px-6 py-4 border-b border-green-600 hidden lg:table-cell">Margen</th>}
                      <th className="px-6 py-4 border-b border-green-600">Stock</th>
                      <th className="px-6 py-4 text-center border-b border-green-600 hidden sm:table-cell">Stock Min.</th>
                      <th className="px-6 py-4 text-right border-b border-green-600 rounded-tr-lg">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {currentItems.map((product) => {
                      const hasVariants = product.variants && product.variants.length > 0;
                      const isExpanded = expandedRows.has(product.id);

                      return (
                        <React.Fragment key={product.id}>
                          <tr className={`hover:bg-gray-50 transition-colors group ${isExpanded ? 'bg-gray-50' : ''}`}>
                            <td className="px-4 py-4 text-center">
                              {hasVariants && (
                                <button 
                                  onClick={() => toggleRow(product.id)}
                                  className="p-1 text-gray-400 hover:text-gray-700 rounded transition-colors"
                                >
                                  {isExpanded ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                                </button>
                              )}
                            </td>
                            <td className="px-2 py-4 text-center hidden md:table-cell">
                              <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-green-50 text-primary font-extrabold text-xs border border-green-100 shadow-xs">
                                {product.name.charAt(0).toUpperCase()}
                              </span>
                            </td>
                            <td className="px-6 py-4">
                              <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-lg flex items-center justify-center text-white font-bold text-xs shadow-sm"
                                    style={{ backgroundColor: product.color || '#cbd5e1' }}>
                                  {product.name.substring(0, 2).toUpperCase()}
                                </div>
                                <div>
                                  <p className="font-bold text-gray-800 text-sm">{product.name}</p>
                                  {product.sku && <p className="text-xs text-gray-400">{product.sku}</p>}
                                  {!isSummarized && product.lastSupplier && (
                                    <p className="text-[11px] text-blue-600 font-medium lg:hidden flex items-center gap-1 mt-0.5">
                                      <Truck size={11} className="shrink-0" />
                                      <span className="truncate max-w-[160px]">{product.lastSupplier}</span>
                                      {product.suppliers?.length > 1 && <span>(+{product.suppliers.length - 1})</span>}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="px-6 py-4 hidden sm:table-cell"><span className="px-2 py-1 bg-gray-100 text-xs rounded-full font-medium text-gray-600">{product.category}</span></td>
                            {!isSummarized && (
                              <td className="px-4 py-4 hidden lg:table-cell">
                                {product.lastSupplier ? (
                                  <div
                                    title={`Proveedor${product.suppliers?.length > 1 ? 'es' : ''}: ${product.suppliers.join(', ')}`}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 text-blue-700 border border-blue-100 rounded-full text-xs font-semibold max-w-[180px]"
                                  >
                                    <Truck size={12} className="text-blue-500 shrink-0" />
                                    <span className="truncate">{product.lastSupplier}</span>
                                    {product.suppliers?.length > 1 && (
                                      <span className="px-1.5 py-0.2 bg-blue-100 text-blue-800 rounded-full text-[10px] font-black shrink-0">
                                        +{product.suppliers.length - 1}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-xs text-gray-400 italic">Sin registro</span>
                                )}
                              </td>
                            )}
                            {!isSummarized && (
                              <td className="px-6 py-4 font-medium text-sm text-gray-600">
                                {hasVariants ? <span className="italic">Varía</span> : `₲ ${product.price?.toLocaleString()}`}
                              </td>
                            )}
                            {!isSummarized && (
                              <td className="px-6 py-4 font-medium text-sm text-gray-500 hidden md:table-cell">
                                {hasVariants ? '-' : `₲ ${(product.cost || 0).toLocaleString()}`}
                              </td>
                            )}
                            {!isSummarized && (
                              <td className="px-6 py-4 text-sm hidden lg:table-cell">
                                {hasVariants ? <span className="text-gray-400">-</span> : renderMargin(product.price, product.cost)}
                              </td>
                            )}
                            <td className="px-6 py-4 text-sm whitespace-nowrap">
                                {calculateTotalStock(product)}
                            </td>
                            <td className="px-6 py-4 text-center text-sm text-gray-500 hidden sm:table-cell">
                                {hasVariants ? '-' : (product.low_stock || 0)}
                            </td>
                            <td className="px-6 py-4 text-right">
                              <div className="flex items-center justify-end gap-2">
                                <button 
                                  onClick={() => navigate(`/productos/editar/${product.id}`, { state: { page: currentPage } })}
                                  className="p-2 text-blue-500 hover:bg-blue-50 rounded-lg transition-colors border border-transparent hover:border-blue-100"
                                >
                                  <Edit size={18} />
                                </button>
                                {!isSummarized && (
                                  <button 
                                    onClick={() => handleDelete(product.id, product.name)}
                                    className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-100"
                                  >
                                    <Trash2 size={18} />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>

                          {isExpanded && hasVariants && (
                          <tr className="bg-gray-50/50">
                              <td colSpan={isSummarized ? 7 : 11} className="px-2 py-4 md:px-10">
                              <div className="bg-white border border-gray-200 rounded-lg overflow-hidden shadow-sm animate-fadeIn">
                                  <div className="overflow-x-auto">
                                    <table className="w-full text-sm">
                                        <thead className="bg-gray-50 text-xs text-gray-500 uppercase font-semibold border-b border-gray-100">
                                            <tr>
                                                <th className="px-4 py-3 text-left">Variante</th>
                                                {!isSummarized && <th className="px-4 py-3 text-right">Precio</th>}
                                                {!isSummarized && <th className="px-4 py-3 text-right hidden md:table-cell">Coste</th>}
                                                {!isSummarized && <th className="px-4 py-3 text-right hidden lg:table-cell">Margen</th>}
                                                <th className="px-4 py-3 text-center w-24">Stock</th>
                                                <th className="px-4 py-3 text-center w-24 text-orange-600 hidden sm:table-cell">Inv. Bajo</th>
                                                <th className="px-4 py-3 text-right w-32 hidden md:table-cell">SKU</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-100">
                                            {product.variants.map((variant, idx) => (
                                                <tr key={idx} className="hover:bg-gray-50">
                                                    <td className="px-4 py-3 font-medium text-gray-700">{variant.name}</td>
                                                    {!isSummarized && <td className="px-4 py-3 text-right">₲ {variant.price?.toLocaleString()}</td>}
                                                    {!isSummarized && <td className="px-4 py-3 text-right text-gray-500 hidden md:table-cell">₲ {variant.cost?.toLocaleString()}</td>}
                                                    {!isSummarized && <td className="px-4 py-3 text-right hidden lg:table-cell">{renderMargin(variant.price, variant.cost)}</td>}

                                                    <td className={`px-4 py-3 text-center font-bold ${
                                                        (variant.stock <= 0) ? 'text-red-600 bg-red-50' : 
                                                        (variant.stock <= (variant.low_stock || 5)) ? 'text-red-500' : 'text-green-600'
                                                    }`}>
                                                        {variant.stock}
                                                    </td>
                                                    <td className="px-4 py-3 text-center text-orange-600 font-medium hidden sm:table-cell">{variant.low_stock}</td>
                                                    <td className="px-4 py-3 text-right text-xs text-gray-400 hidden md:table-cell">{variant.sku}</td>
                                                </tr>
                                            ))}
                                        </tbody>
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

              {/* ── PAGINADOR PREMIUM ─────────────────────────────── */}
              <div className="border-t border-gray-100 bg-white px-5 py-3 flex flex-col sm:flex-row justify-between items-center gap-3">

                {/* Info registros */}
                <p className="text-xs text-gray-400 whitespace-nowrap">
                  Mostrando <span className="font-semibold text-gray-600">{indexOfFirstItem + 1}</span>–<span className="font-semibold text-gray-600">{Math.min(indexOfLastItem, filteredProducts.length)}</span> de <span className="font-semibold text-gray-600">{filteredProducts.length}</span> productos
                </p>

                {/* Botones de página */}
                <div className="flex items-center justify-center gap-1 flex-wrap">
                  {/* Primera página */}
                  <button
                    onClick={() => setCurrentPage(1)}
                    disabled={currentPage === 1}
                    className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary hover:border-green-300 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    title="Primera página"
                  ><ChevronsLeft size={14} /></button>

                  {/* Anterior */}
                  <button
                    onClick={goToPreviousPage}
                    disabled={currentPage === 1}
                    className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary hover:border-green-300 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    title="Página anterior"
                  ><ChevronLeft size={14} /></button>

                  {/* Números de página */}
                  {Array.from({ length: totalPages }, (_, i) => i + 1)
                    .filter(p => p === 1 || p === totalPages || (p >= currentPage - 1 && p <= currentPage + 1))
                    .reduce((acc, p, idx, arr) => {
                      if (idx > 0 && p - arr[idx - 1] > 1) acc.push('...');
                      acc.push(p);
                      return acc;
                    }, [])
                    .map((item, idx) =>
                      item === '...' ? (
                        <span key={`ellipsis-${idx}`} className="w-8 h-8 flex items-center justify-center text-gray-400 text-sm">…</span>
                      ) : (
                        <button
                          key={item}
                          onClick={() => setCurrentPage(item)}
                          className={`w-8 h-8 flex items-center justify-center rounded-lg text-sm font-medium transition-all border ${
                            currentPage === item
                              ? 'bg-primary text-white border-primary shadow-sm shadow-green-200'
                              : 'bg-white border-gray-200 text-gray-600 hover:bg-green-50 hover:text-primary hover:border-green-300'
                          }`}
                        >{item}</button>
                      )
                    )
                  }

                  {/* Siguiente */}
                  <button
                    onClick={goToNextPage}
                    disabled={currentPage === totalPages}
                    className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary hover:border-green-300 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    title="Página siguiente"
                  ><ChevronRight size={14} /></button>

                  {/* Última página */}
                  <button
                    onClick={() => setCurrentPage(totalPages)}
                    disabled={currentPage === totalPages}
                    className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-green-50 hover:text-primary hover:border-green-300 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    title="Última página"
                  ><ChevronsRight size={14} /></button>
                </div>

                {/* Filas por página */}
                <div className="flex items-center gap-2 text-xs text-gray-500">
                  <span>Filas:</span>
                  <select
                    value={itemsPerPage}
                    onChange={(e) => {
                      setItemsPerPage(Number(e.target.value));
                      setCurrentPage(1);
                    }}
                    className="h-8 border border-gray-200 rounded-lg bg-white px-2 text-sm text-gray-700 focus:outline-none focus:border-primary cursor-pointer transition-colors hover:border-gray-300"
                  >
                    <option value={5}>5</option>
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}