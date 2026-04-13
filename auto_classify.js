const https = require('https');
const http = require('http');

// Configuración desde variables de entorno (GitHub Secrets)
const PLEX_URL = (process.env.PLEX_URL || 'http://192.168.1.107:32400').trim().replace(/\/+$/, '');
const TOKEN = (process.env.PLEX_TOKEN || '').trim();

console.log(`DEBUG: PLEX_URL configurada: ${PLEX_URL ? PLEX_URL.substring(0, 30) + '...' : 'VACÍA'}`);
console.log(`DEBUG: PLEX_TOKEN configurado: ${TOKEN ? 'SI (' + TOKEN.length + ' chars)' : 'NO'}`);

function httpRequest(method, path) {
    return new Promise((resolve, reject) => {
        const fullUrl = `${PLEX_URL}${path}${path.includes('?') ? '&' : '?'}X-Plex-Token=${TOKEN}`;
        const urlObj = new URL(fullUrl);
        const lib = urlObj.protocol === 'https:' ? https : http;
        const options = {
            hostname: urlObj.hostname,
            port: urlObj.port,
            path: urlObj.pathname + urlObj.search,
            method,
            timeout: 30000,
            rejectUnauthorized: false,
            headers: { 'Accept': 'application/xml' }
        };
        const req = lib.request(options, (res) => {
            let data = ''; res.on('data', c => data += c);
            res.on('end', () => resolve({ status: res.statusCode, data }));
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
        req.end();
    });
}

function decode(str) {
    return str.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n)))
        .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function getDecade(year) {
    if (!year) return null;
    if (year < 1970) return 'Clásicas';
    if (year < 1980) return 'Años 70';
    if (year < 1990) return 'Años 80';
    if (year < 2000) return 'Años 90';
    if (year < 2010) return 'Años 2000';
    if (year < 2020) return 'Años 2010';
    return 'Años 2020';
}

const DIRECTORS = [
    "Michael Bay", "Tim Burton", "Zack Snyder", "Steven Spielberg",
    "Ridley Scott", "Christopher Nolan", "M. Night Shyamalan", "Danny Boyle",
    "Quentin Tarantino", "Robert Zemeckis", "Peter Jackson", "James Gunn",
    "Dennis Dugan", "Bryan Singer", "Sam Raimi", "Todd Phillips",
    "Stanley Kubrick", "James Wan", "Edgar Wright", "Francis Lawrence",
    "David Fincher", "James Cameron", "Guillermo del Toro", "Martin Scorsese",
    "Ron Howard", "Roland Emmerich", "Paul Verhoeven", "Shawn Levy",
    "Matthew Vaughn", "Denis Villeneuve", "Robert Rodriguez", "Gore Verbinski",
    "Judd Apatow", "Oliver Stone", "Neill Blomkamp", "Andrew Niccol"
];

const BROTHER_MAP = {
    "Joe Russo": "Dir. Hermanos Russo",
    "Anthony Russo": "Dir. Hermanos Russo",
    "Peter Farrelly": "Dir. Hermanos Farrelly",
    "Bobby Farrelly": "Dir. Hermanos Farrelly",
};

const VALID_DECADES = ['Clásicas', 'Años 70', 'Años 80', 'Años 90', 'Años 2000', 'Años 2010', 'Años 2020'];

async function main() {
    if (!TOKEN) {
        console.error('ERROR: PLEX_TOKEN no configurado');
        process.exit(1);
    }

    console.log(`=== PLEX AUTO-CLASSIFY ===`);
    console.log(`Servidor: ${PLEX_URL}`);
    console.log(`Fecha: ${new Date().toISOString()}\n`);

    // 1. Verificar conexión
    try {
        const id = await httpRequest('GET', '/identity');
        if (id.status !== 200) throw new Error(`HTTP ${id.status}`);
        console.log('✅ Conexión a Plex OK\n');
    } catch (e) {
        console.error(`❌ No se puede conectar a Plex: ${e.message}`);
        process.exit(1);
    }

    // 2. Obtener todas las películas
    const allRes = await httpRequest('GET', '/library/sections/1/all');
    const movieRegex = /ratingKey="(\d+)"[^>]*type="movie"[^>]*title="([^"]*)"(?:[^>]*year="(\d+)")?/g;
    const movies = [];
    let match;
    while ((match = movieRegex.exec(allRes.data)) !== null) {
        movies.push({ key: match[1], title: decode(match[2]), year: match[3] ? parseInt(match[3]) : null });
    }
    console.log(`Total películas: ${movies.length}`);

    // 3. Procesar cada película
    let decadeAdded = 0, directorAdded = 0, alreadyOk = 0, errors = 0;

    for (let i = 0; i < movies.length; i++) {
        const mov = movies[i];
        try {
            const meta = await httpRequest('GET', `/library/metadata/${mov.key}`);

            const existingColls = [];
            const collMatches = meta.data.match(/Collection[^/]*tag="([^"]*)"/g) || [];
            collMatches.forEach(cm => {
                const t = cm.match(/tag="([^"]*)"/);
                if (t) existingColls.push(decode(t[1]));
            });

            const directors = [];
            const dirMatches = meta.data.match(/Director[^/]*tag="([^"]*)"/g) || [];
            dirMatches.forEach(dm => {
                const t = dm.match(/tag="([^"]*)"/);
                if (t) directors.push(decode(t[1]));
            });

            const newColls = [];

            // Verificar década
            const hasDecade = existingColls.some(c => VALID_DECADES.includes(c));
            if (!hasDecade && mov.year) {
                const decade = getDecade(mov.year);
                if (decade) { newColls.push(decade); decadeAdded++; }
            }

            // Verificar director
            for (const dir of directors) {
                if (BROTHER_MAP[dir]) {
                    if (!existingColls.includes(BROTHER_MAP[dir])) {
                        newColls.push(BROTHER_MAP[dir]);
                        directorAdded++;
                    }
                } else if (DIRECTORS.includes(dir)) {
                    const collName = `Dir. ${dir}`;
                    if (!existingColls.includes(collName)) {
                        newColls.push(collName);
                        directorAdded++;
                    }
                }
            }

            if (newColls.length > 0) {
                const allColls = [...new Set([...existingColls, ...newColls])];
                const params = allColls.map((c, idx) =>
                    `collection%5B${idx}%5D.tag.tag=${encodeURIComponent(c)}`
                ).join('&');
                const putRes = await httpRequest('PUT', `/library/metadata/${mov.key}?${params}`);
                if (putRes.status === 200) {
                    console.log(`✅ "${mov.title}" (${mov.year}) -> +${newColls.join(', ')}`);
                } else {
                    console.log(`❌ "${mov.title}" HTTP ${putRes.status}`);
                    errors++;
                }
            } else {
                alreadyOk++;
            }
        } catch (e) {
            errors++;
        }

        // Progreso cada 100
        if ((i + 1) % 100 === 0) console.log(`  ... ${i + 1}/${movies.length} procesadas`);
    }

    console.log(`\n${'═'.repeat(50)}`);
    console.log(`📊 RESUMEN`);
    console.log(`${'═'.repeat(50)}`);
    console.log(`Películas analizadas: ${movies.length}`);
    console.log(`Ya clasificadas: ${alreadyOk}`);
    console.log(`Décadas agregadas: ${decadeAdded}`);
    console.log(`Directores agregados: ${directorAdded}`);
    console.log(`Errores: ${errors}`);
    console.log(`${'═'.repeat(50)}`);
}

main().catch(e => { console.error(`ERROR FATAL: ${e.message}`); process.exit(1); });
