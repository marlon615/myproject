// Every country Marlon Tow can be used in: ISO code, name, currency, phone code and road distance unit.
// Used by the sign-up page (country picker) and by the server (to check what was picked).
const RAW = `US|United States|USD|1|mi
AF|Afghanistan|AFN|93|km
AL|Albania|ALL|355|km
DZ|Algeria|DZD|213|km
AS|American Samoa|USD|1|mi
AD|Andorra|EUR|376|km
AO|Angola|AOA|244|km
AI|Anguilla|XCD|1|mi
AG|Antigua and Barbuda|XCD|1|mi
AR|Argentina|ARS|54|km
AM|Armenia|AMD|374|km
AW|Aruba|AWG|297|km
AU|Australia|AUD|61|km
AT|Austria|EUR|43|km
AZ|Azerbaijan|AZN|994|km
BS|Bahamas|BSD|1|mi
BH|Bahrain|BHD|973|km
BD|Bangladesh|BDT|880|km
BB|Barbados|BBD|1|km
BY|Belarus|BYN|375|km
BE|Belgium|EUR|32|km
BZ|Belize|BZD|501|mi
BJ|Benin|XOF|229|km
BM|Bermuda|BMD|1|km
BT|Bhutan|BTN|975|km
BO|Bolivia|BOB|591|km
BA|Bosnia and Herzegovina|BAM|387|km
BW|Botswana|BWP|267|km
BR|Brazil|BRL|55|km
VG|British Virgin Islands|USD|1|mi
BN|Brunei|BND|673|km
BG|Bulgaria|BGN|359|km
BF|Burkina Faso|XOF|226|km
BI|Burundi|BIF|257|km
CV|Cabo Verde|CVE|238|km
KH|Cambodia|KHR|855|km
CM|Cameroon|XAF|237|km
CA|Canada|CAD|1|km
KY|Cayman Islands|KYD|1|mi
CF|Central African Republic|XAF|236|km
TD|Chad|XAF|235|km
CL|Chile|CLP|56|km
CN|China|CNY|86|km
CO|Colombia|COP|57|km
KM|Comoros|KMF|269|km
CG|Congo|XAF|242|km
CD|Congo (DRC)|CDF|243|km
CR|Costa Rica|CRC|506|km
CI|Côte d'Ivoire|XOF|225|km
HR|Croatia|EUR|385|km
CU|Cuba|CUP|53|km
CW|Curaçao|ANG|599|km
CY|Cyprus|EUR|357|km
CZ|Czechia|CZK|420|km
DK|Denmark|DKK|45|km
DJ|Djibouti|DJF|253|km
DM|Dominica|XCD|1|mi
DO|Dominican Republic|DOP|1|km
EC|Ecuador|USD|593|km
EG|Egypt|EGP|20|km
SV|El Salvador|USD|503|km
GQ|Equatorial Guinea|XAF|240|km
ER|Eritrea|ERN|291|km
EE|Estonia|EUR|372|km
SZ|Eswatini|SZL|268|km
ET|Ethiopia|ETB|251|km
FJ|Fiji|FJD|679|km
FI|Finland|EUR|358|km
FR|France|EUR|33|km
GF|French Guiana|EUR|594|km
PF|French Polynesia|XPF|689|km
GA|Gabon|XAF|241|km
GM|Gambia|GMD|220|km
GE|Georgia|GEL|995|km
DE|Germany|EUR|49|km
GH|Ghana|GHS|233|km
GI|Gibraltar|GIP|350|km
GR|Greece|EUR|30|km
GL|Greenland|DKK|299|km
GD|Grenada|XCD|1|mi
GP|Guadeloupe|EUR|590|km
GU|Guam|USD|1|mi
GT|Guatemala|GTQ|502|km
GN|Guinea|GNF|224|km
GW|Guinea-Bissau|XOF|245|km
GY|Guyana|GYD|592|km
HT|Haiti|HTG|509|km
HN|Honduras|HNL|504|km
HK|Hong Kong|HKD|852|km
HU|Hungary|HUF|36|km
IS|Iceland|ISK|354|km
IN|India|INR|91|km
ID|Indonesia|IDR|62|km
IR|Iran|IRR|98|km
IQ|Iraq|IQD|964|km
IE|Ireland|EUR|353|km
IL|Israel|ILS|972|km
IT|Italy|EUR|39|km
JM|Jamaica|JMD|1|km
JP|Japan|JPY|81|km
JO|Jordan|JOD|962|km
KZ|Kazakhstan|KZT|7|km
KE|Kenya|KES|254|km
KI|Kiribati|AUD|686|km
XK|Kosovo|EUR|383|km
KW|Kuwait|KWD|965|km
KG|Kyrgyzstan|KGS|996|km
LA|Laos|LAK|856|km
LV|Latvia|EUR|371|km
LB|Lebanon|LBP|961|km
LS|Lesotho|LSL|266|km
LR|Liberia|LRD|231|mi
LY|Libya|LYD|218|km
LI|Liechtenstein|CHF|423|km
LT|Lithuania|EUR|370|km
LU|Luxembourg|EUR|352|km
MO|Macao|MOP|853|km
MG|Madagascar|MGA|261|km
MW|Malawi|MWK|265|km
MY|Malaysia|MYR|60|km
MV|Maldives|MVR|960|km
ML|Mali|XOF|223|km
MT|Malta|EUR|356|km
MH|Marshall Islands|USD|692|mi
MQ|Martinique|EUR|596|km
MR|Mauritania|MRU|222|km
MU|Mauritius|MUR|230|km
YT|Mayotte|EUR|262|km
MX|Mexico|MXN|52|km
FM|Micronesia|USD|691|mi
MD|Moldova|MDL|373|km
MC|Monaco|EUR|377|km
MN|Mongolia|MNT|976|km
ME|Montenegro|EUR|382|km
MS|Montserrat|XCD|1|mi
MA|Morocco|MAD|212|km
MZ|Mozambique|MZN|258|km
MM|Myanmar|MMK|95|km
NA|Namibia|NAD|264|km
NR|Nauru|AUD|674|km
NP|Nepal|NPR|977|km
NL|Netherlands|EUR|31|km
NC|New Caledonia|XPF|687|km
NZ|New Zealand|NZD|64|km
NI|Nicaragua|NIO|505|km
NE|Niger|XOF|227|km
NG|Nigeria|NGN|234|km
MK|North Macedonia|MKD|389|km
MP|Northern Mariana Islands|USD|1|mi
NO|Norway|NOK|47|km
OM|Oman|OMR|968|km
PK|Pakistan|PKR|92|km
PW|Palau|USD|680|mi
PS|Palestine|ILS|970|km
PA|Panama|PAB|507|km
PG|Papua New Guinea|PGK|675|km
PY|Paraguay|PYG|595|km
PE|Peru|PEN|51|km
PH|Philippines|PHP|63|km
PL|Poland|PLN|48|km
PT|Portugal|EUR|351|km
PR|Puerto Rico|USD|1|mi
QA|Qatar|QAR|974|km
RE|Réunion|EUR|262|km
RO|Romania|RON|40|km
RU|Russia|RUB|7|km
RW|Rwanda|RWF|250|km
KN|Saint Kitts and Nevis|XCD|1|mi
LC|Saint Lucia|XCD|1|mi
VC|Saint Vincent and the Grenadines|XCD|1|mi
WS|Samoa|WST|685|km
SM|San Marino|EUR|378|km
ST|São Tomé and Príncipe|STN|239|km
SA|Saudi Arabia|SAR|966|km
SN|Senegal|XOF|221|km
RS|Serbia|RSD|381|km
SC|Seychelles|SCR|248|km
SL|Sierra Leone|SLE|232|km
SG|Singapore|SGD|65|km
SX|Sint Maarten|ANG|1|km
SK|Slovakia|EUR|421|km
SI|Slovenia|EUR|386|km
SB|Solomon Islands|SBD|677|km
SO|Somalia|SOS|252|km
ZA|South Africa|ZAR|27|km
KR|South Korea|KRW|82|km
SS|South Sudan|SSP|211|km
ES|Spain|EUR|34|km
LK|Sri Lanka|LKR|94|km
SD|Sudan|SDG|249|km
SR|Suriname|SRD|597|km
SE|Sweden|SEK|46|km
CH|Switzerland|CHF|41|km
SY|Syria|SYP|963|km
TW|Taiwan|TWD|886|km
TJ|Tajikistan|TJS|992|km
TZ|Tanzania|TZS|255|km
TH|Thailand|THB|66|km
TL|Timor-Leste|USD|670|km
TG|Togo|XOF|228|km
TO|Tonga|TOP|676|km
TT|Trinidad and Tobago|TTD|1|km
TN|Tunisia|TND|216|km
TR|Türkiye|TRY|90|km
TM|Turkmenistan|TMT|993|km
TC|Turks and Caicos Islands|USD|1|mi
TV|Tuvalu|AUD|688|km
UG|Uganda|UGX|256|km
UA|Ukraine|UAH|380|km
AE|United Arab Emirates|AED|971|km
GB|United Kingdom|GBP|44|mi
VI|U.S. Virgin Islands|USD|1|mi
UY|Uruguay|UYU|598|km
UZ|Uzbekistan|UZS|998|km
VU|Vanuatu|VUV|678|km
VE|Venezuela|VES|58|km
VN|Vietnam|VND|84|km
YE|Yemen|YER|967|km
ZM|Zambia|ZMW|260|km
ZW|Zimbabwe|USD|263|km`;

export const COUNTRIES = RAW.split('\n').map((line) => {
  const [code, name, currency, dial, unit] = line.split('|');
  return { code, name, currency, dial, unit };
});

const BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

export const DEFAULT_COUNTRY = 'US';

export function countryInfo(code) {
  return BY_CODE.get(String(code || '').toUpperCase()) || null;
}

/** Countries sorted by name, with the default (United States) first, for the picker. */
export function countriesForPicker() {
  const rest = COUNTRIES.filter((c) => c.code !== DEFAULT_COUNTRY).sort((a, b) => a.name.localeCompare(b.name));
  return [BY_CODE.get(DEFAULT_COUNTRY), ...rest];
}

/** Every currency used by some country, for the "different currency" option. */
export const CURRENCIES = [...new Set(COUNTRIES.map((c) => c.currency).concat(['USD', 'EUR', 'GBP']))].sort();
