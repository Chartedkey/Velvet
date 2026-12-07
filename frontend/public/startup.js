const reason = new URLSearchParams(location.search).get('error');
if (reason) {
  document.getElementById('status').textContent = reason;
}
