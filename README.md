# Frecuencias del CREA

Buscador para la lista de frecuencias del CREA de la Real Academia Española, con aspecto GTK3 Adwaita oscuro. HTML, CSS y JS estáticos: no hay dependencias ni paso de compilación.

## Datos

La lista no está en el repositorio. La descarga el workflow de despliegue (`.github/workflows/pages.yml` → `scripts/fetch-data.sh`) y la publica junto a la página en `data/CREA_total.zip`:

1. [corpus.rae.es/frec/CREA_total.zip](https://corpus.rae.es/frec/CREA_total.zip);
2. si la RAE no responde, la copia de 2009 en archive.org, idéntica byte a byte al archivo actual.

La página no puede descargarla directamente de la RAE: su servidor está detrás de un filtro de bots de Cloudflare y no envía cabeceras CORS. archive.org tampoco envía CORS.

En la primera visita la página descarga `data/CREA_total.zip` (4,3 MB) y crea el índice. Luego lo guarda en IndexedDB, así que las siguientes visitas no descargan nada. El menú permite volver a descargarla o abrir otra lista de la RAE con el mismo formato.

## Búsqueda

| Consulta | Resultado |
|---|---|
| `cas` | formas que empiezan por `cas`, ordenadas por rango |
| `como` | `como` y `cómo`: no distingue tildes, la grafía exacta va primero |
| `*ción`, `?asa` | comodines: `*` es cualquier secuencia y `?` es un solo carácter |
| `casa perro gato` | varias palabras separadas por espacios o comas, una fila por palabra |

Columnas: rango, frecuencia absoluta, frecuencia por millón de palabras y escala Zipf (log10 de apariciones por cada mil millones). El panel lateral añade la cobertura acumulada del corpus hasta ese rango y la banda de frecuencia.

Teclado:

| Tecla | Acción |
|---|---|
| Cualquier letra | se escribe en la búsqueda |
| ↑ ↓ RePág AvPág | mover la selección |
| Intro | seleccionar el texto de la búsqueda |
| Esc | borrar la búsqueda |
| Ctrl+O | abrir archivo |

La consulta se guarda en la URL (`#palabra`).
