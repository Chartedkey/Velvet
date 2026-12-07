if (new URLSearchParams(location.search).has('error')) {
  document.getElementById('status').textContent = 'Локальный сервер завершился. Закройте окно и запустите Velvet снова.';
}
