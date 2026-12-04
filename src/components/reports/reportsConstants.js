export const PALETTE = [
  '#10B981', '#3B82F6', '#8B5CF6', '#F59E0B', '#06B6D4',
  '#EC4899', '#6366F1', '#14B8A6', '#F97316', '#A855F7',
  '#64748B', '#E11D48', '#0284C7', '#84CC16', '#F43F5E',
  '#22C55E', '#EAB308', '#38BDF8', '#D946EF', '#475569',
  '#059669', '#2563EB', '#7C3AED', '#D97706', '#0D9488',
  '#DB2777', '#4F46E5', '#EA580C', '#65A30D', '#0891B2',
  '#BE123C', '#16A34A', '#CA8A04', '#9333EA'
];

export const CAP_COLORS = {
  'Mega Cap': '#10B981',     // Emerald
  'Large Cap': '#3B82F6',    // Blue
  'Mid Cap': '#F59E0B',      // Amber
  'Small Cap': '#8B5CF6',    // Purple
  'Micro Cap': '#EC4899',    // Pink / Rose
  'Cash': '#64748B',         // Slate
  'Unknown': '#94A3B8'
};

export const BENCHMARK_COLORS = {
  'NIFTY_50': '#3B82F6',
  'NIFTY_MIDCAP_150': '#F59E0B',
  'NIFTY_SMALLCAP_250': '#8B5CF6',
  'SP_500': '#EC4899',
  'NASDAQ': '#06B6D4'
};

export const BENCHMARK_LABELS = {
  'NIFTY_50': 'Nifty 50',
  'NIFTY_MIDCAP_150': 'Nifty Midcap 150',
  'NIFTY_SMALLCAP_250': 'Nifty Smallcap 250',
  'SP_500': 'S&P 500',
  'NASDAQ': 'NASDAQ'
};

export const CANONICAL_SECTORS = [
  'Aerospace & Defence',
  'Automobile & Auto Components',
  'Banking',
  'Capital Goods & Heavy Engineering',
  'Capital Markets & Asset Management',
  'Cement & Building Materials',
  'Chemicals & Specialty Chemicals',
  'Commercial & Business Services',
  'Construction & Infrastructure',
  'Consumer Discretionary & Retail',
  'Consumer Electronics & Appliances',
  'Consumer Staples & FMCG',
  'Diversified Conglomerates',
  'Electrical Equipment & Cables',
  'Enterprise Cloud & Internet',
  'Fertilizers & Agrochemicals',
  'Financial Services & NBFC',
  'Gems, Jewellery & Luxury',
  'Healthcare Services & Hospitals',
  'Information Technology & Software',
  'Insurance',
  'Logistics & Transportation',
  'Media & Entertainment',
  'Metals, Mining & Materials',
  'Oil, Gas & Energy',
  'Packaging & Paper Products',
  'Pharmaceuticals & Biotechnology',
  'Power & Utilities',
  'Real Estate',
  'Semiconductors & Hardware',
  'Telecommunication',
  'Textiles & Apparel',
  'Travel, Tourism & Hospitality',
  'Cash, Debt & Other'
];

const CANONICAL_SET = new Set(CANONICAL_SECTORS);

// Exact deterministic mapping of AMFI/NSE/BSE Basic Industries & Yahoo GICS Industries (lowercased, single-space normalized)
export const EXACT_INDUSTRY_TO_SECTOR = {
  // Aerospace & Defence
  'aerospace & defense': 'Aerospace & Defence',
  'aerospace & defence': 'Aerospace & Defence',
  'ship building & allied services': 'Aerospace & Defence',

  // Automobile & Auto Components
  '2/3 wheelers': 'Automobile & Auto Components',
  'passenger cars & utility vehicles': 'Automobile & Auto Components',
  'commercial vehicles': 'Automobile & Auto Components',
  'tractors': 'Automobile & Auto Components',
  'auto components & equipments': 'Automobile & Auto Components',
  'auto precision forgings & ev systems': 'Automobile & Auto Components',
  'precision engineered automotive components': 'Automobile & Auto Components',
  'electric two-wheelers': 'Automobile & Auto Components',
  'two & three-wheelers oem': 'Automobile & Auto Components',
  'passenger vehicles & commercial vehicles oem': 'Automobile & Auto Components',
  'tyres & rubber products': 'Automobile & Auto Components',
  'auto dealer': 'Automobile & Auto Components',
  'trading - auto components': 'Automobile & Auto Components',
  'dealers-commercial vehicles, tractors, construction vehicles': 'Automobile & Auto Components',
  'auto manufacturers': 'Automobile & Auto Components',
  'auto parts': 'Automobile & Auto Components',
  'auto & truck dealerships': 'Automobile & Auto Components',
  'recreational vehicles': 'Automobile & Auto Components',

  // Banking
  'public sector bank': 'Banking',
  'private sector bank': 'Banking',
  'other bank': 'Banking',
  'small finance bank': 'Banking',
  'public sector commercial banking': 'Banking',
  'private commercial banking': 'Banking',
  'banks - regional': 'Banking',
  'banks - diversified': 'Banking',

  // Capital Markets & Asset Management
  'asset management company': 'Capital Markets & Asset Management',
  'depositories, clearing houses and other intermediaries': 'Capital Markets & Asset Management',
  'exchange and data platform': 'Capital Markets & Asset Management',
  'stock exchanges & clearing corporations': 'Capital Markets & Asset Management',
  'stock exchanges & financial infrastructure': 'Capital Markets & Asset Management',
  'financial products distributor': 'Capital Markets & Asset Management',
  'other capital market related services': 'Capital Markets & Asset Management',
  'ratings': 'Capital Markets & Asset Management',
  'stockbroking & allied': 'Capital Markets & Asset Management',
  'capital markets': 'Capital Markets & Asset Management',
  'asset management': 'Capital Markets & Asset Management',
  'wealth & asset management': 'Capital Markets & Asset Management',
  'financial data & stock exchanges': 'Capital Markets & Asset Management',
  'etf / index fund': 'Capital Markets & Asset Management',
  'etf / liquid instrument': 'Capital Markets & Asset Management',

  // Insurance
  'life insurance': 'Insurance',
  'general insurance': 'Insurance',
  'insurance distributors': 'Insurance',
  'insurance - life': 'Insurance',
  'insurance - property & casualty': 'Insurance',
  'insurance - diversified': 'Insurance',
  'insurance brokers': 'Insurance',

  // Financial Services & NBFC
  'non banking financial company (nbfc)': 'Financial Services & NBFC',
  'non-banking financial company (nbfc)': 'Financial Services & NBFC',
  'housing finance company': 'Financial Services & NBFC',
  'microfinance institutions': 'Financial Services & NBFC',
  'financial institution': 'Financial Services & NBFC',
  'holding company': 'Financial Services & NBFC',
  'investment company': 'Financial Services & NBFC',
  'other financial services': 'Financial Services & NBFC',
  'financial technology (fintech)': 'Financial Services & NBFC',
  'credit services': 'Financial Services & NBFC',
  'mortgage finance': 'Financial Services & NBFC',
  'financial conglomerates': 'Financial Services & NBFC',
  'shell companies': 'Financial Services & NBFC',

  // Electrical Equipment & Cables
  'heavy electrical equipment': 'Electrical Equipment & Cables',
  'other electrical equipment': 'Electrical Equipment & Cables',
  'cables - electricals': 'Electrical Equipment & Cables',
  'electrical equipment & parts': 'Electrical Equipment & Cables',
  'heavy electricals & power engineering': 'Electrical Equipment & Cables',
  'high voltage electrical equipment': 'Electrical Equipment & Cables',
  'power & distribution transformers': 'Electrical Equipment & Cables',
  'ac generators & electric machinery': 'Electrical Equipment & Cables',
  'engineered batteries & power electronics': 'Electrical Equipment & Cables',
  'energy transition & transmission equipment': 'Electrical Equipment & Cables',

  // Power & Utilities
  'power generation': 'Power & Utilities',
  'power - transmission': 'Power & Utilities',
  'power distribution': 'Power & Utilities',
  'power trading': 'Power & Utilities',
  'integrated power utilities': 'Power & Utilities',
  'multi utilities': 'Power & Utilities',
  'water supply & management': 'Power & Utilities',
  'waste management': 'Power & Utilities',
  'pollution & treatment controls': 'Power & Utilities',
  'utilities - regulated electric': 'Power & Utilities',
  'utilities - independent power producers': 'Power & Utilities',
  'utilities - renewable': 'Power & Utilities',
  'utilities - diversified': 'Power & Utilities',
  'utilities - regulated water': 'Power & Utilities',
  'hydroelectric power generation': 'Power & Utilities',
  'renewable power generation, solar & wind epc': 'Power & Utilities',
  'solar': 'Power & Utilities',

  // Capital Goods & Heavy Engineering
  'industrial machinery': 'Capital Goods & Heavy Engineering',
  'industrial products': 'Capital Goods & Heavy Engineering',
  'other industrial products': 'Capital Goods & Heavy Engineering',
  'compressors, pumps & diesel engines': 'Capital Goods & Heavy Engineering',
  'abrasives & bearings': 'Capital Goods & Heavy Engineering',
  'castings & forgings': 'Capital Goods & Heavy Engineering',
  'construction vehicles': 'Capital Goods & Heavy Engineering',
  'railway wagons': 'Capital Goods & Heavy Engineering',
  'glass - industrial': 'Capital Goods & Heavy Engineering',
  'plastic products - industrial': 'Capital Goods & Heavy Engineering',
  'rubber': 'Capital Goods & Heavy Engineering',
  'specialty industrial machinery': 'Capital Goods & Heavy Engineering',
  'farm & heavy construction machinery': 'Capital Goods & Heavy Engineering',
  'metal fabrication': 'Capital Goods & Heavy Engineering',
  'tools & accessories': 'Capital Goods & Heavy Engineering',
  'industrial distribution': 'Capital Goods & Heavy Engineering',
  'cryogenic equipment & engineering': 'Capital Goods & Heavy Engineering',
  'water control machinery & precision engineering': 'Capital Goods & Heavy Engineering',
  'cnc machine tools & machining centers': 'Capital Goods & Heavy Engineering',
  'metallic flexible hoses & flow solutions': 'Capital Goods & Heavy Engineering',
  'welding equipment & consumables': 'Capital Goods & Heavy Engineering',

  // Metals, Mining & Materials
  'iron & steel': 'Metals, Mining & Materials',
  'iron & steel products': 'Metals, Mining & Materials',
  'ferro & silica manganese': 'Metals, Mining & Materials',
  'pig iron': 'Metals, Mining & Materials',
  'sponge iron': 'Metals, Mining & Materials',
  'aluminium': 'Metals, Mining & Materials',
  'primary aluminium & alloys': 'Metals, Mining & Materials',
  'aluminium powders, pastes & foils': 'Metals, Mining & Materials',
  'coated steel products': 'Metals, Mining & Materials',
  'copper': 'Metals, Mining & Materials',
  'zinc': 'Metals, Mining & Materials',
  'precious metals': 'Metals, Mining & Materials',
  'diversified metals': 'Metals, Mining & Materials',
  'aluminium, copper & zinc products': 'Metals, Mining & Materials',
  'electrodes & refractories': 'Metals, Mining & Materials',
  'refractory materials & ramming mass': 'Metals, Mining & Materials',
  'thermostatic bimetals & shunt resistors': 'Metals, Mining & Materials',
  'industrial minerals': 'Metals, Mining & Materials',
  'coal': 'Metals, Mining & Materials',
  'trading - metals': 'Metals, Mining & Materials',
  'trading - minerals': 'Metals, Mining & Materials',
  'steel': 'Metals, Mining & Materials',
  'aluminum': 'Metals, Mining & Materials',
  'other industrial metals & mining': 'Metals, Mining & Materials',
  'other precious metals & mining': 'Metals, Mining & Materials',
  'thermal coal': 'Metals, Mining & Materials',
  'coking coal': 'Metals, Mining & Materials',

  // Chemicals & Specialty Chemicals
  'specialty chemicals': 'Chemicals & Specialty Chemicals',
  'commodity chemicals': 'Chemicals & Specialty Chemicals',
  'dyes and pigments': 'Chemicals & Specialty Chemicals',
  'petrochemicals': 'Chemicals & Specialty Chemicals',
  'carbon black': 'Chemicals & Specialty Chemicals',
  'industrial gases': 'Chemicals & Specialty Chemicals',
  'explosives': 'Chemicals & Specialty Chemicals',
  'printing inks': 'Chemicals & Specialty Chemicals',
  'trading - chemicals': 'Chemicals & Specialty Chemicals',
  'chemicals': 'Chemicals & Specialty Chemicals',

  // Fertilizers & Agrochemicals
  'fertilizers': 'Fertilizers & Agrochemicals',
  'pesticides & agrochemicals': 'Fertilizers & Agrochemicals',
  'agricultural inputs': 'Fertilizers & Agrochemicals',

  // Cement & Building Materials
  'cement & cement products': 'Cement & Building Materials',
  'other construction materials': 'Cement & Building Materials',
  'ceramics': 'Cement & Building Materials',
  'sanitary ware': 'Cement & Building Materials',
  'granites & marbles': 'Cement & Building Materials',
  'plywood boards/ laminates': 'Cement & Building Materials',
  'paints': 'Cement & Building Materials',
  'glass - consumer': 'Cement & Building Materials',
  'building materials': 'Cement & Building Materials',
  'building products & equipment': 'Cement & Building Materials',

  // Construction & Infrastructure
  'civil construction': 'Construction & Infrastructure',
  'road assetstoll, annuity, hybrid-annuity': 'Construction & Infrastructure',
  'dredging': 'Construction & Infrastructure',
  'engineering & construction': 'Construction & Infrastructure',
  'infrastructure operations': 'Construction & Infrastructure',

  // Real Estate
  'residential, commercial projects': 'Real Estate',
  'real estate investment trusts (reits)': 'Real Estate',
  'real estate related services': 'Real Estate',
  'real estate - development': 'Real Estate',
  'real estate - diversified': 'Real Estate',
  'real estate services': 'Real Estate',
  'reit - diversified': 'Real Estate',
  'reit - office': 'Real Estate',
  'reit - retail': 'Real Estate',

  // Information Technology & Software
  'computers - software & consulting': 'Information Technology & Software',
  'software products': 'Information Technology & Software',
  'it enabled services': 'Information Technology & Software',
  'data processing services': 'Information Technology & Software',
  'business process outsourcing (bpo)/ knowledge process outsourcing (kpo)': 'Information Technology & Software',
  'information technology services': 'Information Technology & Software',
  'software - application': 'Information Technology & Software',
  'software - infrastructure': 'Information Technology & Software',
  'electronics & computer distribution': 'Information Technology & Software',

  // Enterprise Cloud & Internet
  'e-retail/ e-commerce': 'Enterprise Cloud & Internet',
  'internet & catalogue retail': 'Enterprise Cloud & Internet',
  'web based media and service': 'Enterprise Cloud & Internet',
  'internet content & information': 'Enterprise Cloud & Internet',
  'internet retail': 'Enterprise Cloud & Internet',

  // Semiconductors & Hardware
  'computers hardware & equipments': 'Semiconductors & Hardware',
  'semiconductors': 'Semiconductors & Hardware',
  'semiconductor equipment & materials': 'Semiconductors & Hardware',
  'electronic components': 'Semiconductors & Hardware',
  'electronic manufacturing services (ems)': 'Semiconductors & Hardware',
  'computer hardware': 'Semiconductors & Hardware',
  'communication equipment': 'Semiconductors & Hardware',

  // Consumer Electronics & Appliances
  'consumer electronics': 'Consumer Electronics & Appliances',
  'household appliances': 'Consumer Electronics & Appliances',
  'furnishings, fixtures & appliances': 'Consumer Electronics & Appliances',

  // Pharmaceuticals & Biotechnology
  'pharmaceuticals': 'Pharmaceuticals & Biotechnology',
  'biotechnology': 'Pharmaceuticals & Biotechnology',
  'drug manufacturers - general': 'Pharmaceuticals & Biotechnology',
  'drug manufacturers - specialty & generic': 'Pharmaceuticals & Biotechnology',

  // Healthcare Services & Hospitals
  'hospital': 'Healthcare Services & Hospitals',
  'healthcare service provider': 'Healthcare Services & Hospitals',
  'healthcare research, analytics & technology': 'Healthcare Services & Hospitals',
  'medical equipment & supplies': 'Healthcare Services & Hospitals',
  'pharmacy retail': 'Healthcare Services & Hospitals',
  'medical care facilities': 'Healthcare Services & Hospitals',
  'diagnostics & research': 'Healthcare Services & Hospitals',
  'medical devices': 'Healthcare Services & Hospitals',
  'medical instruments & supplies': 'Healthcare Services & Hospitals',
  'health information services': 'Healthcare Services & Hospitals',

  // Textiles & Apparel
  'garments & apparels': 'Textiles & Apparel',
  'other textile products': 'Textiles & Apparel',
  'trading - textile products': 'Textiles & Apparel',
  'jute & jute products': 'Textiles & Apparel',
  'textile manufacturing': 'Textiles & Apparel',
  'apparel manufacturing': 'Textiles & Apparel',

  // Consumer Discretionary & Retail
  'diversified retail': 'Consumer Discretionary & Retail',
  'speciality retail': 'Consumer Discretionary & Retail',
  'specialty retail': 'Consumer Discretionary & Retail',
  'distributors': 'Consumer Discretionary & Retail',
  'footwear': 'Consumer Discretionary & Retail',
  'furniture, home furnishing': 'Consumer Discretionary & Retail',
  'houseware': 'Consumer Discretionary & Retail',
  'leather and leather products': 'Consumer Discretionary & Retail',
  'leisure products': 'Consumer Discretionary & Retail',
  'plastic products - consumer': 'Consumer Discretionary & Retail',
  'diversified consumer products': 'Consumer Discretionary & Retail',
  'restaurants': 'Consumer Discretionary & Retail',
  'education': 'Consumer Discretionary & Retail',
  'e-learning': 'Consumer Discretionary & Retail',
  'other consumer services': 'Consumer Discretionary & Retail',
  'apparel retail': 'Consumer Discretionary & Retail',
  'department stores': 'Consumer Discretionary & Retail',
  'discount stores': 'Consumer Discretionary & Retail',
  'footwear & accessories': 'Consumer Discretionary & Retail',
  'leisure': 'Consumer Discretionary & Retail',
  'education & training services': 'Consumer Discretionary & Retail',

  // Consumer Staples & FMCG
  'diversified fmcg': 'Consumer Staples & FMCG',
  'personal care': 'Consumer Staples & FMCG',
  'household products': 'Consumer Staples & FMCG',
  'stationary': 'Consumer Staples & FMCG',
  'packaged foods': 'Consumer Staples & FMCG',
  'dairy products': 'Consumer Staples & FMCG',
  'edible oil': 'Consumer Staples & FMCG',
  'breweries & distilleries': 'Consumer Staples & FMCG',
  'other beverages': 'Consumer Staples & FMCG',
  'cigarettes & tobacco products': 'Consumer Staples & FMCG',
  'tea & coffee': 'Consumer Staples & FMCG',
  'sugar': 'Consumer Staples & FMCG',
  'animal feed': 'Consumer Staples & FMCG',
  'meat products including poultry': 'Consumer Staples & FMCG',
  'seafood': 'Consumer Staples & FMCG',
  'other food products': 'Consumer Staples & FMCG',
  'other agricultural products': 'Consumer Staples & FMCG',
  'household & personal products': 'Consumer Staples & FMCG',
  'beverages - brewers': 'Consumer Staples & FMCG',
  'beverages - wineries & distilleries': 'Consumer Staples & FMCG',
  'beverages - non-alcoholic': 'Consumer Staples & FMCG',
  'tobacco': 'Consumer Staples & FMCG',
  'confectioners': 'Consumer Staples & FMCG',
  'farm products': 'Consumer Staples & FMCG',
  'food distribution': 'Consumer Staples & FMCG',

  // Gems, Jewellery & Luxury
  'gems, jewellery and watches': 'Gems, Jewellery & Luxury',
  'luxury goods': 'Gems, Jewellery & Luxury',

  // Packaging & Paper Products
  'packaging': 'Packaging & Paper Products',
  'paper & paper products': 'Packaging & Paper Products',
  'forest products': 'Packaging & Paper Products',
  'packaging & containers': 'Packaging & Paper Products',
  'lumber & wood production': 'Packaging & Paper Products',

  // Logistics & Transportation
  'logistics solution provider': 'Logistics & Transportation',
  'port & port services': 'Logistics & Transportation',
  'airport & airport services': 'Logistics & Transportation',
  'shipping': 'Logistics & Transportation',
  'road transport': 'Logistics & Transportation',
  'transport related services': 'Logistics & Transportation',
  'integrated freight & logistics': 'Logistics & Transportation',
  'marine shipping': 'Logistics & Transportation',
  'trucking': 'Logistics & Transportation',
  'railroads': 'Logistics & Transportation',
  'airports & air services': 'Logistics & Transportation',

  // Travel, Tourism & Hospitality
  'hotels & resorts': 'Travel, Tourism & Hospitality',
  'tour, travel related services': 'Travel, Tourism & Hospitality',
  'airline': 'Travel, Tourism & Hospitality',
  'amusement parks/ other recreation': 'Travel, Tourism & Hospitality',
  'wellness': 'Travel, Tourism & Hospitality',
  'lodging': 'Travel, Tourism & Hospitality',
  'resorts & casinos': 'Travel, Tourism & Hospitality',
  'travel services': 'Travel, Tourism & Hospitality',
  'airlines': 'Travel, Tourism & Hospitality',

  // Telecommunication
  'telecom - cellular & fixed line services': 'Telecommunication',
  'telecom - infrastructure': 'Telecommunication',
  'telecom - equipment & accessories': 'Telecommunication',
  'other telecom services': 'Telecommunication',
  'telecom services': 'Telecommunication',

  // Media & Entertainment
  'film production, distribution & exhibition': 'Media & Entertainment',
  'tv broadcasting & software production': 'Media & Entertainment',
  'digital entertainment': 'Media & Entertainment',
  'electronic media': 'Media & Entertainment',
  'print media': 'Media & Entertainment',
  'advertising & media agencies': 'Media & Entertainment',
  'media & entertainment': 'Media & Entertainment',
  'printing & publication': 'Media & Entertainment',
  'entertainment': 'Media & Entertainment',
  'broadcasting': 'Media & Entertainment',
  'publishing': 'Media & Entertainment',
  'advertising agencies': 'Media & Entertainment',

  // Oil, Gas & Energy
  'oil exploration & production': 'Oil, Gas & Energy',
  'refineries & marketing': 'Oil, Gas & Energy',
  'lubricants': 'Oil, Gas & Energy',
  'gas transmission/marketing': 'Oil, Gas & Energy',
  'lpg/cng/png/lng supplier': 'Oil, Gas & Energy',
  'trading - gas': 'Oil, Gas & Energy',
  'offshore support solution drilling': 'Oil, Gas & Energy',
  'oil equipment & services': 'Oil, Gas & Energy',
  'oil storage & transportation': 'Oil, Gas & Energy',
  'oil & gas integrated': 'Oil, Gas & Energy',
  'oil & gas e&p': 'Oil, Gas & Energy',
  'oil & gas refining & marketing': 'Oil, Gas & Energy',
  'oil & gas equipment & services': 'Oil, Gas & Energy',
  'oil & gas midstream': 'Oil, Gas & Energy',
  'utilities - regulated gas': 'Oil, Gas & Energy',

  // Commercial & Business Services
  'diversified commercial services': 'Commercial & Business Services',
  'trading & distributors': 'Commercial & Business Services',
  'consulting services': 'Commercial & Business Services',
  'specialty business services': 'Commercial & Business Services',
  'staffing & employment services': 'Commercial & Business Services',
  'security & protection services': 'Commercial & Business Services',

  // Diversified Conglomerates
  'diversified': 'Diversified Conglomerates',
  'conglomerates': 'Diversified Conglomerates',

  // Cash & Debt
  'cash, debt & other': 'Cash, Debt & Other'
};

// Verified company-level overrides where coarse AMFI basic industry differs from primary business model
export const SYMBOL_SECTOR_OVERRIDES = {
  'SYRMA': 'Semiconductors & Hardware',
  'KAYNES': 'Semiconductors & Hardware',
  'AVALON': 'Semiconductors & Hardware',
  'CYIENTDLM': 'Aerospace & Defence',
  'NETWEB': 'Semiconductors & Hardware',
  'DRONEACHARYA': 'Aerospace & Defence',
  'IGIL': 'Gems, Jewellery & Luxury',
  'SAGILITY': 'Healthcare Services & Hospitals',
  'MSFT': 'Enterprise Cloud & Internet',
  'CRM': 'Enterprise Cloud & Internet',
  'PLTR': 'Enterprise Cloud & Internet',
  'ANET': 'Semiconductors & Hardware',
  'AEROFLEX': 'Capital Goods & Heavy Engineering',
  'REDINGTON': 'Information Technology & Software',
  'HBLENGINE': 'Electrical Equipment & Cables',
  'MARINE': 'Electrical Equipment & Cables',
  'TIMEX': 'Consumer Discretionary & Retail',
  'UMIYA-MRO': 'Real Estate',
  'UMIYAMRO': 'Real Estate',
  'UMIYA_MRO': 'Real Estate',
  'BIRETRR': 'Real Estate',
  'KRTRR': 'Real Estate',
  'NXSTRR': 'Real Estate',
  'ILFSTRANS': 'Construction & Infrastructure',
  'ILFSENGG': 'Construction & Infrastructure',
  'GUJGASLTD': 'Oil, Gas & Energy',
  'LIQUIDBEES': 'Capital Markets & Asset Management',
  'ECAPINSURE': 'Capital Markets & Asset Management',
  'ATLPPE1': 'Electrical Equipment & Cables',
  'ROCKPPE1': 'Commercial & Business Services',
  'AREM': 'Pharmaceuticals & Biotechnology',
  'SPPPOLY': 'Packaging & Paper Products',
  'BALCO': 'Chemicals & Specialty Chemicals',
  'CUPID': 'Consumer Staples & FMCG',
  'JISLDVREQS': 'Capital Goods & Heavy Engineering',
  'CPL': 'Capital Goods & Heavy Engineering',
  'CPEDU': 'Commercial & Business Services',
  'CPCAP': 'Financial Services & NBFC',
  'CPS': 'Textiles & Apparel',
  'TOYAMSL': 'Media & Entertainment'
};

const LEGACY_ALIASES = {
  'Retail & Consumer Discretionary': 'Consumer Discretionary & Retail',
  'Consumer Discretionary': 'Consumer Discretionary & Retail',
  'Retail': 'Consumer Discretionary & Retail',
  'Consumer Electronics & Hardware': 'Consumer Electronics & Appliances',
  'Banking & Financials': 'Banking',
  'Financials': 'Financial Services & NBFC',
  'Financial': 'Financial Services & NBFC',
  'Financial Services': 'Financial Services & NBFC',
  'NBFC': 'Financial Services & NBFC',
  'IT': 'Information Technology & Software',
  'Technology': 'Information Technology & Software',
  'Info Tech': 'Information Technology & Software',
  'Information Technology': 'Information Technology & Software',
  'Auto': 'Automobile & Auto Components',
  'Automobile': 'Automobile & Auto Components',
  'Automotive': 'Automobile & Auto Components',
  'Automobiles & Auto Components': 'Automobile & Auto Components',
  'Pharma': 'Pharmaceuticals & Biotechnology',
  'Healthcare & Pharma': 'Pharmaceuticals & Biotechnology',
  'Healthcare & Pharmaceuticals': 'Pharmaceuticals & Biotechnology',
  'Hospital': 'Healthcare Services & Hospitals',
  'Hospitals': 'Healthcare Services & Hospitals',
  'Healthcare Services': 'Healthcare Services & Hospitals',
  'Metals': 'Metals, Mining & Materials',
  'Mining': 'Metals, Mining & Materials',
  'Materials': 'Metals, Mining & Materials',
  'Metals & Mining': 'Metals, Mining & Materials',
  'Chemicals': 'Chemicals & Specialty Chemicals',
  'Chemicals & Materials': 'Chemicals & Specialty Chemicals',
  'Capital Goods': 'Capital Goods & Heavy Engineering',
  'Capital Goods & Industrials': 'Capital Goods & Heavy Engineering',
  'Power': 'Power & Utilities',
  'Power & Electrical Equipment': 'Power & Utilities',
  'Electrical Equipment': 'Electrical Equipment & Cables',
  'Real Estate & Construction': 'Real Estate',
  'Realty': 'Real Estate',
  'Infrastructure & Real Estate': 'Construction & Infrastructure',
  'Oil & Gas': 'Oil, Gas & Energy',
  'Energy': 'Oil, Gas & Energy',
  'Energy, Power & Utilities': 'Oil, Gas & Energy',
  'FMCG': 'Consumer Staples & FMCG',
  'Consumer Staples': 'Consumer Staples & FMCG',
  'Telecommunication & Media': 'Telecommunication',
  'Diversified & Other': 'Diversified Conglomerates',
  'Diversified': 'Diversified Conglomerates'
};

function cleanIndustryKey(val) {
  return String(val || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Standard Unified Sector Normalization
 * Maps canonical sectors, 188 AMFI/NSE/BSE Basic Industries, Yahoo GICS Industries,
 * and legacy aliases into the unified 34-sector taxonomy without over-generalization.
 */
export function normalizeSector(raw) {
  if (!raw) return 'Diversified Conglomerates';
  const trimmed = String(raw).replace(/\s+/g, ' ').trim();
  if (CANONICAL_SET.has(trimmed)) return trimmed;
  if (LEGACY_ALIASES[trimmed]) return LEGACY_ALIASES[trimmed];

  const exactHit = EXACT_INDUSTRY_TO_SECTOR[trimmed.toLowerCase()];
  if (exactHit) return exactHit;

  const s = trimmed.toLowerCase();

  // 1. Aerospace & Defence (evaluated strictly before Capital Goods)
  if (s.includes('aerospace') || s.includes('defence') || s.includes('defense') || s.includes('ship building') || s.includes('shipbuilding')) {
    return 'Aerospace & Defence';
  }

  // 2. Automobile & Auto Components
  if (s.includes('auto') || s.includes('vehicle') || /\b(tyre|tyres|tire|tires)\b/i.test(s) || s.includes('ancillar') || s.includes('motor') || s.includes('two wheeler') || s.includes('four wheeler') || s.includes('2/3 wheeler') || s.includes('tractor') || s.includes('powertrain')) {
    return 'Automobile & Auto Components';
  }

  // 3. Banking
  if (s.includes('bank') || s.includes('banking')) {
    return 'Banking';
  }

  // 4. Insurance (evaluated before generic Financial Services)
  if (s.includes('insurance')) {
    return 'Insurance';
  }

  // 5. Capital Markets & Asset Management (evaluated before generic Financial Services)
  if (s.includes('asset management') || s.includes('stockbroking') || s.includes('broking') || s.includes('depository') || s.includes('depositories') || s.includes('stock exchange') || s.includes('exchange and data') || s.includes('capital market') || s.includes('wealth') || s.includes('ratings') || /\b(amc|etf)\b/i.test(s)) {
    return 'Capital Markets & Asset Management';
  }

  // 6. Financial Services & NBFC
  if (s.includes('finance') || s.includes('financial') || s.includes('nbfc') || s.includes('fintech') || s.includes('housing fin') || s.includes('lending') || s.includes('investment') || s.includes('holding company') || s.includes('credit')) {
    return 'Financial Services & NBFC';
  }

  // 7. Semiconductors & Hardware
  if (s.includes('semiconductor') || s.includes('chip') || s.includes('foundry') || s.includes('electronic manufacturing') || s.includes('electronic component') || /\bems\b/i.test(s) || s.includes('computers hardware') || s.includes('computer hardware') || s.includes('communication equipment')) {
    return 'Semiconductors & Hardware';
  }

  // 8. Enterprise Cloud & Internet
  if (s.includes('cloud') || s.includes('e-commerce') || s.includes('ecommerce') || s.includes('e-retail') || s.includes('internet') || s.includes('hyperscaler') || /\bsaas\b/i.test(s)) {
    return 'Enterprise Cloud & Internet';
  }

  // 9. Consumer Electronics & Appliances
  if (s.includes('consumer electronics') || s.includes('household appliance') || s.includes('home appliance') || s.includes('furnishings, fixtures & appliances')) {
    return 'Consumer Electronics & Appliances';
  }

  // 10. Textiles & Apparel (evaluated before Retail & Capital Goods)
  if (s.includes('textile') || s.includes('garment') || s.includes('apparel') || s.includes('jute') || s.includes('cotspin') || s.includes('linen') || s.includes('hosiery')) {
    return 'Textiles & Apparel';
  }

  // 11. Consumer Discretionary & Retail
  if (s.includes('retail') || s.includes('footwear') || s.includes('furniture') || s.includes('home furnishing') || s.includes('houseware') || s.includes('leather') || s.includes('leisure') || s.includes('restaurant') || s.includes('education') || s.includes('e-learning') || s.includes('consumer disc')) {
    return 'Consumer Discretionary & Retail';
  }

  // 12. Healthcare Services & Hospitals (evaluated before IT & Pharma)
  if ((s.includes('hospital') && !s.includes('hospitality')) || s.includes('diagnostic') || s.includes('pathology') || s.includes('eyecare') || s.includes('clinic') || s.includes('healthcare service') || s.includes('healthcare research') || s.includes('medical equipment') || s.includes('medical device') || s.includes('medical care') || s.includes('health information')) {
    return 'Healthcare Services & Hospitals';
  }

  // 13. Pharmaceuticals & Biotechnology
  if (s.includes('pharma') || s.includes('biotech') || s.includes('drug') || s.includes('formulation') || /\bapi\b/i.test(s) || s.includes('cdmo') || /\bcro\b/i.test(s) || s.includes('vaccine') || s.includes('therapeutics')) {
    return 'Pharmaceuticals & Biotechnology';
  }

  // 14. Information Technology & Software
  if (s.includes('information technology') || s.includes('software') || /\bit\b/i.test(s) || s.includes('it enabled') || s.includes('it services') || s.includes('bpo') || s.includes('kpo') || s.includes('data processing') || s.includes('analytics') || /\b(ai|genai)\b/i.test(s) || (s.includes('tech') && !s.includes('biotech') && !s.includes('fintech') && !s.includes('medtech'))) {
    return 'Information Technology & Software';
  }

  // 15. Electrical Equipment & Cables (evaluated before Power & Capital Goods)
  if (s.includes('electrical equipment') || s.includes('cables - electrical') || s.includes('transformer') || s.includes('switchgear') || s.includes('electricals')) {
    return 'Electrical Equipment & Cables';
  }

  // 16. Power & Utilities
  if (s.includes('power generation') || s.includes('power - transmission') || s.includes('power distribution') || s.includes('power trading') || s.includes('power utilities') || s.includes('multi utilities') || s.includes('utilities - ') || s.includes('water supply') || s.includes('waste management') || s.includes('hydro') || s.includes('solar') || s.includes('wind')) {
    return 'Power & Utilities';
  }

  // 17. Packaging & Paper Products (evaluated before Capital Goods)
  if (s.includes('packaging') || s.includes('paper & paper') || s.includes('forest product') || s.includes('lumber')) {
    return 'Packaging & Paper Products';
  }

  // 18. Metals, Mining & Materials (includes Iron & Steel Products, Electrodes, Coal, Minerals)
  if (s.includes('metal') || s.includes('mining') || s.includes('mineral') || s.includes('steel') || s.includes('iron') || s.includes('aluminium') || s.includes('aluminum') || s.includes('copper') || s.includes('zinc') || s.includes('manganese') || s.includes('electrodes') || s.includes('refractor') || /\bcoal\b/i.test(s)) {
    return 'Metals, Mining & Materials';
  }

  // 19. Fertilizers & Agrochemicals (evaluated before Chemicals)
  if (s.includes('fertilizer') || s.includes('agrochem') || s.includes('pesticide') || s.includes('agricultural input')) {
    return 'Fertilizers & Agrochemicals';
  }

  // 20. Chemicals & Specialty Chemicals
  if (s.includes('chemical') || s.includes('petrochem') || s.includes('fluorochem') || s.includes('dyes') || s.includes('pigment') || s.includes('carbon black') || s.includes('explosive') || s.includes('industrial gases') || s.includes('printing ink')) {
    return 'Chemicals & Specialty Chemicals';
  }

  // 21. Cement & Building Materials (evaluated before Real Estate & Construction)
  if (s.includes('cement') || s.includes('construction material') || s.includes('building material') || s.includes('building product') || s.includes('ceramic') || s.includes('sanitary ware') || s.includes('granite') || s.includes('marble') || s.includes('plywood') || s.includes('laminate') || s.includes('paints')) {
    return 'Cement & Building Materials';
  }

  // 22. Real Estate (evaluated before Construction & Infra)
  if (s.includes('realty') || s.includes('real estate') || s.includes('reit') || s.includes('residential, commercial')) {
    return 'Real Estate';
  }

  // 23. Construction & Infrastructure
  if (s.includes('civil construction') || s.includes('engineering & construction') || s.includes('construction') || s.includes('road assets') || s.includes('dredging') || s.includes('infrastructure')) {
    return 'Construction & Infrastructure';
  }

  // 24. Capital Goods & Heavy Engineering (Strictly Industrial Machinery / Products / Bearings / Wagons / Pumps)
  if (s.includes('capital good') || s.includes('heavy engineering') || s.includes('industrial machinery') || s.includes('industrial product') || s.includes('compressors') || s.includes('pumps') || s.includes('bearings') || s.includes('abrasives') || s.includes('castings') || s.includes('forgings') || s.includes('railway wagon') || s.includes('construction vehicle') || s.includes('cryogenic') || s.includes('metal fabrication') || s.includes('machine tool')) {
    return 'Capital Goods & Heavy Engineering';
  }

  // 25. Gems, Jewellery & Luxury
  if (s.includes('jewel') || s.includes('gem') || s.includes('diamond') || s.includes('luxury')) {
    return 'Gems, Jewellery & Luxury';
  }

  // 26. Logistics & Transportation
  if (s.includes('logistics') || s.includes('transport') || s.includes('freight') || s.includes('cargo') || s.includes('courier') || s.includes('shipping') || /\b(port|ports|airport)\b/i.test(s) || s.includes('railroad') || s.includes('trucking')) {
    return 'Logistics & Transportation';
  }

  // 27. Travel, Tourism & Hospitality
  if (s.includes('hotel') || s.includes('resort') || s.includes('travel') || s.includes('tourism') || s.includes('hospitality') || s.includes('airline') || s.includes('lodging') || s.includes('amusement') || s.includes('wellness')) {
    return 'Travel, Tourism & Hospitality';
  }

  // 28. Consumer Staples & FMCG
  if (s.includes('fmcg') || s.includes('food') || s.includes('beverage') || s.includes('edible oil') || s.includes('tobacco') || s.includes('distiller') || s.includes('brewer') || s.includes('personal care') || s.includes('household product') || s.includes('dairy') || s.includes('sugar') || s.includes('tea & coffee') || s.includes('seafood') || s.includes('animal feed') || s.includes('agricultural product') || s.includes('staple')) {
    return 'Consumer Staples & FMCG';
  }

  // 29. Oil, Gas & Energy
  if (s.includes('oil') || /\bgas\b/i.test(s) || s.includes('petroleum') || s.includes('refiner') || s.includes('lubricant') || s.includes('energy')) {
    return 'Oil, Gas & Energy';
  }

  // 30. Telecommunication
  if (s.includes('telecom')) {
    return 'Telecommunication';
  }

  // 31. Media & Entertainment
  if (s.includes('media') || s.includes('entertainment') || s.includes('film') || s.includes('broadcast') || s.includes('publishing') || s.includes('printing') || s.includes('advertising')) {
    return 'Media & Entertainment';
  }

  // 32. Commercial & Business Services
  if (s.includes('commercial service') || s.includes('trading & distributor') || s.includes('consulting') || s.includes('staffing') || s.includes('business service') || s.includes('security & protection')) {
    return 'Commercial & Business Services';
  }

  // 33. Cash & Debt Instruments
  if (s.includes('cash') || s.includes('debt') || s.includes('treps') || s.includes('repo') || s.includes('debenture') || s.includes('money market') || s.includes('gilt') || s.includes('treasury')) {
    return 'Cash, Debt & Other';
  }

  return 'Diversified Conglomerates';
}

/**
 * Canonical Stock Sector Resolver
 * Resolves exact canonical sector using:
 * 1) Verified corporate symbol overrides
 * 2) Exact AMFI / NSE / Screener / Yahoo industry mapping (basicIndustry/industry BEFORE coarse sector)
 * 3) Canonical sector label validation
 * 4) Deterministic company name / symbol rules (never defaulting to Capital Goods & Heavy Engineering)
 */
export function resolveCanonicalSector(fundamentals = {}, name = '', symbol = '') {
  const cleanSym = String(symbol || fundamentals?.symbol || '').replace(/\.(NS|BO)$/i, '').toUpperCase().trim();
  if (cleanSym && SYMBOL_SECTOR_OVERRIDES[cleanSym]) {
    return SYMBOL_SECTOR_OVERRIDES[cleanSym];
  }

  // Check specific industry fields FIRST so authentic industry overrides any poisoned legacy sector tag
  const specificIndustries = [
    fundamentals?.basicIndustry,
    fundamentals?.industry,
    fundamentals?.yahooIndustry,
    fundamentals?.broadIndustry
  ].filter(v => v && !['Unknown', 'Diversified & Other', 'Other', 'General', 'Diversified'].includes(String(v).trim()));

  for (const ind of specificIndustries) {
    const key = cleanIndustryKey(ind);
    if (EXACT_INDUSTRY_TO_SECTOR[key]) {
      return EXACT_INDUSTRY_TO_SECTOR[key];
    }
  }

  for (const ind of specificIndustries) {
    const normalized = normalizeSector(ind);
    if (normalized && normalized !== 'Diversified Conglomerates') {
      return normalized;
    }
  }

  const rawSec = String(fundamentals?.sector || fundamentals?.amfiSector || '').trim();
  const isGenericSec = !rawSec || ['Unknown', 'Diversified & Other', 'Other', 'General', 'US Equities'].includes(rawSec);

  if (!isGenericSec) {
    const key = cleanIndustryKey(rawSec);
    if (EXACT_INDUSTRY_TO_SECTOR[key]) {
      return EXACT_INDUSTRY_TO_SECTOR[key];
    }
    if (CANONICAL_SET.has(rawSec)) {
      return rawSec;
    }
    const normalizedSec = normalizeSector(rawSec);
    if (normalizedSec && normalizedSec !== 'Diversified Conglomerates') {
      return normalizedSec;
    }
  }

  // Deterministic company name & symbol resolution (primarily for newly added SMEs lacking metadata)
  const n = `${name || fundamentals?.name || ''} ${cleanSym}`.toLowerCase();

  if (/\b(aerospace|defence|defense|hal|bel|bdl|mazdock|cochinship|grse|swandef|sigmaadv|krishnadef|datapattns|zentec|paras|astramicro|mtartech|droneacharya|shipbuilders?)\b/i.test(n) || n.includes('hindustan aero') || n.includes('bharat elec') || n.includes('bharat dynamics') || n.includes('garden reach') || n.includes('swan defence')) {
    return 'Aerospace & Defence';
  }
  if (/\b(motor|auto|tyre|tyres|tire|maruti|hyundai|bosch|motherson|eicher|tvsmotor|lumax|sonacoms|gabriel|sansera|ather|rkforge|dhoot|shripiston|tatamotors|tmpv|tmcv|asahiindia)\b/i.test(n) || n.includes('auto')) {
    return 'Automobile & Auto Components';
  }
  if (/\b(bank|banks|banking|mahabank|karurvysya|esafsfb|pnb|sbi|hdfcbank|icicibank|kotakbank|axisbank|indusindbk|canbk|unionbank|idbi|federalbnk|bandhanbnk|rblbank|cub|aubank|equitasbnk)\b/i.test(n)) {
    return 'Banking';
  }
  if (/\b(insurance|sbigen|sbilife|hdfclife|icicilife|icicipruli|icicigi|starhealth|niacl|gicre|lici|godigit)\b/i.test(n) || n.includes('insurance')) {
    return 'Insurance';
  }
  if (/\b(bse|nse|mcx|cdsl|cams|kfintech|hdfcamc|nam-india|utiamc|angelone|motilalofs|groww|billionbrains|360one|crisil|icra|nuvama|etf|nifty|bees|amc)\b/i.test(n) || n.includes('asset management') || n.includes('stock exchange') || n.includes('broking')) {
    return 'Capital Markets & Asset Management';
  }
  if (/\b(finance|finserv|fincorp|nbfc|bajfinance|bajajfinsv|cholafin|shriramfin|muthootfin|lichsgfin|poonawalla|sgfin|tfciltd|jiofin|sbicard|dccl|paytm|policybzr)\b/i.test(n) || n.includes('finance') || n.includes('credit')) {
    return 'Financial Services & NBFC';
  }
  if (/\b(semiconductor|syrma|avalon|kaynes|ebgng|newjaisa|netweb|nvda|nvidia|tsm|tsmc|avgo|broadcom|anet|arista|moschip)\b/i.test(n)) {
    return 'Semiconductors & Hardware';
  }
  if (/\b(msft|microsoft|goog|googl|google|meta|amzn|amazon|crm|salesforce|pltr|palantir|e2e|naukri|eternal|zomato|swiggy|nykaa|indiamart|justdial|cartrade)\b/i.test(n)) {
    return 'Enterprise Cloud & Internet';
  }
  if (/\b(aapl|apple|dixon|amber|pgel|voltas|bluestarco|whirlpool|crompton|havells|vguard|symphony|bajaj elec|ttkprestig|lgeindia|ifbind)\b/i.test(n) || n.includes('appliances')) {
    return 'Consumer Electronics & Appliances';
  }
  if (/\b(hospital|diagnostic|lalpathlab|artemismed|kmcshil|apollohosp|maxhealth|fortis|medanta|indgn|sagility|nidan|polymed)\b/i.test(n) || (n.includes('hospital') && !n.includes('hospitality')) || n.includes('healthcare') || n.includes('medical')) {
    return 'Healthcare Services & Hospitals';
  }
  if (/\b(pharma|biotech|lab|sunpharma|drreddy|cipla|divislab|torntpharm|mankind|lupin|zyduslife|aurobindo|alkem|biocon|lauruslabs|ipcalab|solara|corona|guficbio|sailife|sudeepphrm|ajantpharm|blissgvs|kpl|sequent|viyash|shukramed|shukraphar|mediorg|sunrest|arem)\b/i.test(n) || n.includes('pharma') || n.includes('lifescience') || n.includes('remed')) {
    return 'Pharmaceuticals & Biotechnology';
  }
  if (/\b(textile|cotspin|garment|apparel|linen|hosiery|filatex|pageind|kprmill|trident|welspunliv|raymond|arvind|sbc|gokex|kitex|cedaar|siddhicots|bhandari|neelam|gajanand)\b/i.test(n) || n.includes('textile') || n.includes('garment') || n.includes('cotspin') || n.includes('apparel')) {
    return 'Textiles & Apparel';
  }
  if (/\b(tcs|infy|infosys|wipro|hcltech|techm|ltim|ltm|mphasis|coforge|persistent|eclerx|fractal|ofss|protean|satech|trust|synoptics|vertexplus|quadpro|quicktouch|tridhya|mgsl)\b/i.test(n) || n.includes('software') || n.includes('technologies') || n.includes('infotech') || n.includes('ites') || n.includes('geo solutions')) {
    return 'Information Technology & Software';
  }
  if (/\b(bhel|abb|siemens|cgpower|gvt&d|gvtd|powerindia|enrin|taril|tdpowersys|qpower|marsons|marine|polycab|kei|rrkabel|fincables|aparinds|konstelec|ailimited)\b/i.test(n) || n.includes('electrical') || n.includes('transformer') || n.includes('cables')) {
    return 'Electrical Equipment & Cables';
  }
  if (/\b(ntpc|ntpcgreen|powergrid|tatapower|adanipower|adanigreen|adaniensol|suzlon|torntpower|jswenergy|nhpc|sjvn|jnpr|cesc|iex|wabag|kkvapow)\b/i.test(n) || n.includes('power gen') || n.includes('utilities')) {
    return 'Power & Utilities';
  }
  if (/\b(bulkcorp|satipoly|uflex|epl|jkpaper|tnpl|wstcstpapr|moldtkpac|cosmofirst|tcplpack|huhtamaki)\b/i.test(n) || n.includes('packaging') || n.includes('paper')) {
    return 'Packaging & Paper Products';
  }
  if (/\b(steel|metal|iron|aluminium|aluminum|copper|zinc|coal|mining|mineral|tatasteel|jswsteel|hindalco|vedl|hindzinc|sail|jindalstel|nmdc|coalindia|20microns|adanient|shyammetl|manakcoat|sbcl|rpel|mmp|ausl|abhapower|swastik|nmsteel|qfil|precision)\b/i.test(n) || n.includes('steel') || n.includes('metal') || n.includes('foil') || n.includes('pipe')) {
    return 'Metals, Mining & Materials';
  }
  if (/\b(coromandel|piind|upl|bayercrop|sumichem|rallis|chamblfert|deepakfert|fact|rcf|gnfc|paradeep)\b/i.test(n) || n.includes('fertilizer') || n.includes('agrochem') || n.includes('pesticide')) {
    return 'Fertilizers & Agrochemicals';
  }
  if (/\b(srf|fluorochem|neogen|hscl|igpl|fcl|shreepushk|bodalchem|grwrhitech|aartiind|deepakntr|navinfluor|pidilitind|solarinds|premexpln|biopol|snehaa|vscl|ritezone)\b/i.test(n) || n.includes('chem') || n.includes('organic') || n.includes('polymer')) {
    return 'Chemicals & Specialty Chemicals';
  }
  if (/\b(ultracemco|ambujacem|shreecem|dalmiabharat|jkcement|ramcocem|asianpaint|bergepaint|kansainer|kajariacer|cera|centuryply|greenpanel)\b/i.test(n) || n.includes('cement') || n.includes('paint') || n.includes('ceramic')) {
    return 'Cement & Building Materials';
  }
  if (/\b(dlf|lodha|godrejprop|oberoirlty|prestige|brigade|sobha|phoenixltd|embassy|mindspace|biret|krt|nxst|ganeshhou|3pland|dirl)\b/i.test(n) || n.includes('realty') || n.includes('real estate') || n.includes('reit')) {
    return 'Real Estate';
  }
  if (/\b(lt|larsen|rvnl|ircon|nbcc|ncc|knrcon|pncinfra|irb|grinfra|kpil|kec|enginerin|hcc|capacite|mayasheel|rilinfra|manav|k2infra|vlinfra|tgl|transwind)\b/i.test(n) || n.includes('infra') || n.includes('construct')) {
    return 'Construction & Infrastructure';
  }
  if (/\b(inoxindia|jash|macpower|aeroflex|ador|adorweld|cumminsind|thermax|elgiequip|ksb|titagarh|jwl|texrail|bewltd|deem|sonamac|presstonic|astral|supremeind)\b/i.test(n) || n.includes('machinery') || n.includes('roll-tech') || n.includes('engineering')) {
    return 'Capital Goods & Heavy Engineering';
  }
  if (/\b(titan|kalyankjil|senco|skygold|shankesh|igil|thangamayl|pcjeweller|shubhlaxmi)\b/i.test(n) || n.includes('jewel') || n.includes('diamond')) {
    return 'Gems, Jewellery & Luxury';
  }
  if (/\b(adaniports|jswinfra|concor|delhivery|shadowfax|vrllog|bluedart|tci|allcargo|gmr|gmrairport|pranik|deccantran|marinetran|jalan)\b/i.test(n) || n.includes('logistics') || n.includes('transol') || n.includes('marinetran') || n.includes('shipping')) {
    return 'Logistics & Transportation';
  }
  if (/\b(indhotel|itchotels|theleela|chalet|eihotel|lemontree|indigo|tbotek|easemytrip|deltacorp|sajhotels|irctc)\b/i.test(n) || n.includes('hotel') || n.includes('resort') || n.includes('tourism') || n.includes('hospitality')) {
    return 'Travel, Tourism & Hospitality';
  }
  if (/\b(pvr|pvrinox|suntv|zeel|saregama|tipsmusic|nazara|network18|dbcorp|jagran)\b/i.test(n) || n.includes('media') || n.includes('entertainment') || n.includes('cinema')) {
    return 'Media & Entertainment';
  }
  if (/\b(bhartiartl|airtel|idea|industower|tatacomm|hfcl|tejasnet|iti|stltech|railtel)\b/i.test(n) || n.includes('telecom')) {
    return 'Telecommunication';
  }
  if (/\b(reliance|ongc|oil|ioc|bpcl|hpcl|gail|petronet|igl|mgl|gujgasltd|castrolind|aakash|deepinds)\b/i.test(n) || n.includes('petroleum') || n.includes('refiner')) {
    return 'Oil, Gas & Energy';
  }
  if (/\b(hindunilvr|itc|nestleind|britania|britannia|dabur|marico|godrejcp|colpal|vbl|radico|unitdspr|tataconsum|patanjali|cupid|modinatur|tastybite|balramchin|avantifeed|vishwas|conti)\b/i.test(n) || n.includes('fmcg') || n.includes('food') || n.includes('dairy') || n.includes('sugar') || n.includes('agri seeds')) {
    return 'Consumer Staples & FMCG';
  }
  if (/\b(dmart|trent|vmm|arvindfasn|vedant|manyavar|abfrl|bataindia|relaxo|metrobrand|campus|jublfood|devyani|westlife|sapphire|nilkamal|timex|medplus|lenskart)\b/i.test(n) || n.includes('retail') || n.includes('footwear')) {
    return 'Consumer Discretionary & Retail';
  }
  if (/\b(sfml|armour|whiteforce|bmetrics|visaman|divyadhan|jiwanram|ishan|quess|teamlease|sis|cmsinfo|rites|bls)\b/i.test(n) || n.includes('facility') || n.includes('security') || n.includes('outsourcing') || n.includes('supply chain') || n.includes('recycling')) {
    return 'Commercial & Business Services';
  }

  return 'Diversified Conglomerates';
}

const GENERIC_SECTOR_LABELS = new Set([
  'Unknown',
  'US Equities',
  'General',
  'Diversified & Other',
  'Diversified',
  'Other',
  'Equity',
  'N/A'
]);

/**
 * Shared canonical equity sector resolver across holdings, metadata, reports, stock analysis, and journal.
 * Authoritative industry fields always supersede poisoned legacy tags, including pre-v8.4.9 records that carried
 * "Capital Goods & Heavy Engineering" with missing or "Diversified & Other" underlying industry.
 */
export function resolveEquitySector({ holdingSector, meta, fundamentals, name, symbol } = {}) {
  const cleanMeta = meta && typeof meta === 'object' ? meta : {};
  const cleanFunds = fundamentals && typeof fundamentals === 'object' ? fundamentals : {};
  const merged = { ...cleanMeta, ...cleanFunds };

  const hasSpecificIndustry = [merged.basicIndustry, merged.industry, merged.yahooIndustry, merged.broadIndustry]
    .some(v => v && !GENERIC_SECTOR_LABELS.has(String(v).trim()));

  if (hasSpecificIndustry) {
    return resolveCanonicalSector(merged, name, symbol);
  }

  const candidateSectors = [cleanFunds.sector, cleanMeta.sector, holdingSector]
    .map(s => (s ? String(s).trim() : ''))
    .filter(s => s && !GENERIC_SECTOR_LABELS.has(s));

  const hasGenericIndustry = !merged.industry || GENERIC_SECTOR_LABELS.has(String(merged.industry).trim());
  const validCandidate = candidateSectors.find(
    s => !(s === 'Capital Goods & Heavy Engineering' && hasGenericIndustry)
  );

  if (validCandidate) {
    return resolveCanonicalSector({ ...merged, sector: validCandidate }, name, symbol);
  }

  return resolveCanonicalSector({ ...merged, sector: undefined }, name, symbol);
}
