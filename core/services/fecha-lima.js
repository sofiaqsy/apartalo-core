// Dates in Lima time, as the app shows them. toLocaleDateString prepares the format again on every call, and with the
// date and time of every order that was most of the wait in Pedidos (17 Dec 2026). Here each format is prepared once.
const formato = (opciones) => {
  const f = new Intl.DateTimeFormat('es-PE', { ...opciones, timeZone: 'America/Lima' });
  return (valor) => {
    const d = new Date(valor);
    return Number.isNaN(d.getTime()) ? 'Invalid Date' : f.format(d); // the same text toLocaleString gives
  };
};

const FECHA = { year: 'numeric', month: 'numeric', day: 'numeric' };
module.exports = {
  fechaLima: formato(FECHA),                                                       // 3/11/2026
  fechaLimaDosCifras: formato({ day: '2-digit', month: '2-digit', year: 'numeric' }), // 03/11/2026
  horaLima: formato({ hour: '2-digit', minute: '2-digit' }),
  fechaHoraLima: formato({ ...FECHA, hour: 'numeric', minute: 'numeric', second: 'numeric' }),
};
