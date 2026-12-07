use reqwest::{Client, Response, StatusCode};
use semver::Version;
use serde::Deserialize;
use std::time::Duration;
use url::Url;

const REPO: &str = "Chartedkey/Velvet";
const MAX_INSTALLER: usize = 512 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;
const OFFLINE: &str = "GitHub недоступен. Проверьте подключение и повторите проверку.";
const TOKEN_REQUIRED: &str = "Релизы недоступны без авторизации. Для приватного репозитория укажите GitHub Token с правом Contents: Read-only.";
const TOKEN_REJECTED: &str =
    "GitHub отклонил токен. Проверьте срок действия и право Contents: Read-only для Velvet.";
const RATE_LIMIT: &str = "Лимит запросов GitHub исчерпан. Повторите проверку позже.";
const INVALID_PACKAGE: &str = "В релизе отсутствует корректная пара установщика и подписи.";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    id: u64,
    name: String,
    size: usize,
}

#[derive(Clone)]
pub struct Package {
    pub version: Version,
    pub notes: Option<String>,
    pub url: Url,
    pub signature: String,
    private: bool,
    size: usize,
}

pub struct GitHub {
    client: Client,
    api: Url,
    downloads: Url,
}

impl GitHub {
    pub fn new() -> Result<Self> {
        Self::with_origins(
            Url::parse("https://api.github.com/").unwrap(),
            Url::parse("https://github.com/").unwrap(),
        )
    }

    fn with_origins(api: Url, downloads: Url) -> Result<Self> {
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let builder = Client::builder()
            .user_agent("Velvet-Updater")
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(120));
        #[cfg(test)]
        let builder = if api.scheme() == "http" {
            builder.no_proxy()
        } else {
            builder
        };
        let client = builder.build().map_err(|_| OFFLINE)?;
        Ok(Self {
            client,
            api,
            downloads,
        })
    }

    pub fn release_endpoint(&self) -> Url {
        self.api
            .join(&format!("repos/{REPO}/releases?per_page=100"))
            .unwrap()
    }

    fn url(&self, tag: &str, asset: &Asset, private: bool) -> Url {
        if private {
            return self
                .api
                .join(&format!("repos/{REPO}/releases/assets/{}", asset.id))
                .unwrap();
        }
        let mut url = self
            .downloads
            .join(&format!("{REPO}/releases/download/"))
            .unwrap();
        url.path_segments_mut()
            .unwrap()
            .pop_if_empty()
            .push(tag)
            .push(&asset.name);
        url
    }

    async fn api_request(&self, url: Url, accept: &str, token: Option<&str>) -> Result<Response> {
        if url.origin() != self.api.origin() {
            return Err("Недопустимый адрес GitHub API.");
        }
        let mut request = self
            .client
            .get(url)
            .header("Accept", accept)
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        request.send().await.map_err(|_| OFFLINE)
    }

    async fn artifact(&self, url: Url, token: Option<&str>) -> Result<Response> {
        let response = if url.origin() == self.api.origin() {
            self.api_request(url, "application/octet-stream", token)
                .await?
        } else if url.origin() == self.downloads.origin() {
            self.client.get(url).send().await.map_err(|_| OFFLINE)?
        } else {
            return Err("Недопустимый адрес файла GitHub Releases.");
        };
        let response = match response.status() {
            StatusCode::FOUND | StatusCode::TEMPORARY_REDIRECT | StatusCode::SEE_OTHER => {
                let location = response
                    .headers()
                    .get("Location")
                    .and_then(|v| v.to_str().ok());
                let request = redirected_request(&self.client, location)?;
                self.client.execute(request).await.map_err(|_| OFFLINE)?
            }
            _ => response,
        };
        match response.status() {
            StatusCode::OK => Ok(response),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                Err(if token.is_some() {
                    TOKEN_REJECTED
                } else {
                    "Файл релиза недоступен. Проверьте обновления ещё раз."
                })
            }
            _ => Err(OFFLINE),
        }
    }

    pub async fn check(
        &self,
        channel: &str,
        installed: &Version,
        token: Option<&str>,
    ) -> Result<Option<Package>> {
        let endpoint = self.release_endpoint();
        let initial = self
            .api_request(endpoint.clone(), "application/vnd.github+json", None)
            .await?;
        let (response, private) = match initial.status() {
            StatusCode::OK => (initial, false),
            StatusCode::NOT_FOUND | StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => {
                let rate_limited = rate_limit(&initial);
                let token = token.ok_or(if rate_limited {
                    RATE_LIMIT
                } else {
                    TOKEN_REQUIRED
                })?;
                let authenticated = self
                    .api_request(endpoint, "application/vnd.github+json", Some(token))
                    .await?;
                match authenticated.status() {
                    StatusCode::OK => (authenticated, true),
                    StatusCode::TOO_MANY_REQUESTS => return Err(RATE_LIMIT),
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                        return Err(if rate_limit(&authenticated) {
                            RATE_LIMIT
                        } else {
                            TOKEN_REJECTED
                        });
                    }
                    _ => return Err(OFFLINE),
                }
            }
            StatusCode::TOO_MANY_REQUESTS => return Err(RATE_LIMIT),
            _ => return Err(OFFLINE),
        };
        let releases: Vec<Release> = response.json().await.map_err(|_| OFFLINE)?;
        let Some((release, version)) = releases
            .into_iter()
            .filter_map(|release| {
                let version = Version::parse(release.tag_name.strip_prefix('v')?).ok()?;
                let matches = match channel {
                    "stable" => !release.prerelease && version.pre.is_empty(),
                    "test" => release.prerelease && version.pre.as_str().starts_with("test."),
                    _ => false,
                };
                (!release.draft && matches && version > *installed).then_some((release, version))
            })
            .max_by(|a, b| a.1.cmp(&b.1))
        else {
            return Ok(None);
        };

        let expected = format!("Velvet_{version}_x64-setup.exe");
        let installer = release
            .assets
            .iter()
            .find(|asset| {
                asset.name == expected && asset.id > 0 && (1..=MAX_INSTALLER).contains(&asset.size)
            })
            .ok_or(INVALID_PACKAGE)?;
        let signature_name = format!("{expected}.sig");
        let signed = release
            .assets
            .iter()
            .find(|asset| {
                asset.name == signature_name && asset.id > 0 && (1..=4096).contains(&asset.size)
            })
            .ok_or(INVALID_PACKAGE)?;
        let token = token.filter(|_| private);
        let mut response = self
            .artifact(self.url(&release.tag_name, signed, private), token)
            .await?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| OFFLINE)? {
            if bytes.len() + chunk.len() > 4096 {
                return Err(INVALID_PACKAGE);
            }
            bytes.extend_from_slice(&chunk);
        }
        let signature = std::str::from_utf8(&bytes)
            .map_err(|_| INVALID_PACKAGE)?
            .trim();
        if signature.is_empty()
            || !signature
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
        {
            return Err(INVALID_PACKAGE);
        }
        Ok(Some(Package {
            version,
            notes: release.body,
            url: self.url(&release.tag_name, installer, private),
            signature: signature.to_owned(),
            private,
            size: installer.size,
        }))
    }

    pub async fn download(
        &self,
        package: &Package,
        token: Option<&str>,
        mut progress: impl FnMut(usize, u64),
    ) -> Result<Vec<u8>> {
        let token = if package.private {
            Some(token.ok_or(TOKEN_REQUIRED)?)
        } else {
            None
        };
        let mut response = self.artifact(package.url.clone(), token).await?;
        let mut bytes = Vec::with_capacity(package.size);
        while let Some(chunk) = response.chunk().await.map_err(|_| OFFLINE)? {
            if bytes.len() + chunk.len() > package.size {
                return Err(INVALID_PACKAGE);
            }
            bytes.extend_from_slice(&chunk);
            progress(chunk.len(), package.size as u64);
        }
        if bytes.len() != package.size {
            return Err(INVALID_PACKAGE);
        }
        Ok(bytes)
    }
}

fn rate_limit(response: &Response) -> bool {
    response
        .headers()
        .get("x-ratelimit-remaining")
        .is_some_and(|value| value == "0")
}

fn redirected_request(client: &Client, location: Option<&str>) -> Result<reqwest::Request> {
    let url = location
        .and_then(asset_redirect)
        .ok_or("GitHub перенаправил скачивание на недоверенный адрес.")?;
    // The CDN request is constructed from scratch, without the API request's headers.
    client.get(url).build().map_err(|_| OFFLINE)
}

fn asset_redirect(location: &str) -> Option<Url> {
    let url = Url::parse(location).ok()?;
    (url.scheme() == "https"
        && matches!(
            url.host_str(),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
        )
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
    };

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    struct Mock {
        alive: Arc<AtomicBool>,
        private: Arc<AtomicBool>,
        server: Option<std::thread::JoinHandle<()>>,
        url: Url,
    }

    impl Mock {
        fn start() -> Self {
            let socket = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = Url::parse(&format!("http://{}/", socket.local_addr().unwrap())).unwrap();
            socket.set_nonblocking(true).unwrap();
            let alive = Arc::new(AtomicBool::new(true));
            let private = Arc::new(AtomicBool::new(false));
            let running = alive.clone();
            let mode = private.clone();
            let server = std::thread::spawn(move || {
                while running.load(Ordering::Relaxed) {
                    let Ok((mut stream, _)) = socket.accept() else {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    };
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut lines = BufReader::new(&stream).lines().map(|line| line.unwrap());
                    let request = lines.next().unwrap();
                    let token = lines.take_while(|line| !line.is_empty()).find_map(|line| {
                        line.split_once(':').and_then(|(name, value)| {
                            name.eq_ignore_ascii_case("authorization")
                                .then(|| value.trim().to_owned())
                        })
                    });
                    let path = request.split_whitespace().nth(1).unwrap();
                    let is_private = mode.load(Ordering::Relaxed);
                    let tag = if is_private { "v9.0.2" } else { "v9.0.1" };
                    let version = &tag[1..];
                    let name = format!("Velvet_{version}_x64-setup.exe");
                    let (status, body) = if path.contains("?") {
                        match (is_private, token.as_deref()) {
                            (true, None) => ("404 Not Found", String::new()),
                            (true, Some("Bearer expired" | "Bearer invalid")) => ("401 Unauthorized", String::new()),
                            (true, Some("Bearer forbidden")) => ("403 Forbidden", String::new()),
                            (true, Some("Bearer allowed")) | (false, None) => ("200 OK", serde_json::json!([{
                                "tag_name": tag, "draft": false, "prerelease": false, "body": "Release notes",
                                "assets":[{"id":1, "name":name, "size":5}, {"id":2, "name":format!("{name}.sig"), "size":8}]
                            }]).to_string()),
                            _ => panic!("unexpected authorization on metadata"),
                        }
                    } else if path.contains("/assets/") && is_private {
                        assert_eq!(token.as_deref(), Some("Bearer allowed"));
                        (
                            "200 OK",
                            if path.ends_with("/2") {
                                "c2lnbg=="
                            } else {
                                "bytes"
                            }
                            .into(),
                        )
                    } else {
                        assert!(path.contains("/releases/download/") && token.is_none());
                        (
                            "200 OK",
                            if path.ends_with(".sig") {
                                "c2lnbg=="
                            } else {
                                "bytes"
                            }
                            .into(),
                        )
                    };
                    write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                }
            });
            Self {
                alive,
                private,
                server: Some(server),
                url,
            }
        }

        fn client(&self) -> GitHub {
            GitHub::with_origins(self.url.clone(), self.url.clone()).unwrap()
        }
    }

    impl Drop for Mock {
        fn drop(&mut self) {
            self.alive.store(false, Ordering::Relaxed);
            let result = self.server.take().unwrap().join();
            if !std::thread::panicking() {
                result.unwrap();
            }
        }
    }

    #[test]
    fn public_and_private_use_same_client_after_visibility_changes() {
        let api = Mock::start();
        let client = api.client();
        let installed = Version::parse("9.0.0").unwrap();
        runtime().block_on(async {
            let public = client
                .check("stable", &installed, None)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(public.version.to_string(), "9.0.1");
            assert_eq!(
                client.download(&public, None, |_, _| {}).await.unwrap(),
                b"bytes"
            );
            api.private.store(true, Ordering::Relaxed);
            assert_eq!(
                client.check("stable", &installed, None).await.err(),
                Some(TOKEN_REQUIRED)
            );
            for token in ["invalid", "expired", "forbidden"] {
                assert_eq!(
                    client.check("stable", &installed, Some(token)).await.err(),
                    Some(TOKEN_REJECTED)
                );
            }
            let private = client
                .check("stable", &installed, Some("allowed"))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(private.version.to_string(), "9.0.2");
            assert_eq!(
                client
                    .download(&private, Some("allowed"), |_, _| {})
                    .await
                    .unwrap(),
                b"bytes"
            );
            api.private.store(false, Ordering::Relaxed);
            let restored = client
                .check("stable", &installed, Some("expired"))
                .await
                .unwrap()
                .unwrap();
            assert!(!restored.private);
            assert!(client
                .check("test", &installed, None)
                .await
                .unwrap()
                .is_none());
        });
    }

    #[test]
    fn redirect_request_has_no_api_credentials_and_rejects_untrusted_hosts() {
        let client = GitHub::new().unwrap();
        for bad in [
            "http://release-assets.githubusercontent.com/a",
            "https://evil.example/a",
            "https://release-assets.githubusercontent.com.evil.example/a",
            "https://user@release-assets.githubusercontent.com/a",
            "https://release-assets.githubusercontent.com:8080/a",
        ] {
            assert!(
                redirected_request(&client.client, Some(bad)).is_err(),
                "{bad}"
            );
        }
        let cdn = redirected_request(
            &client.client,
            Some("https://release-assets.githubusercontent.com/a?token=cdn"),
        )
        .unwrap();
        assert!(!cdn.headers().contains_key("Authorization"));
        assert!(!cdn.headers().contains_key("X-GitHub-Api-Version"));
    }

    #[test]
    fn unavailable_github_returns_a_readable_error() {
        let mock = Mock::start();
        let client = mock.client();
        drop(mock);
        let installed = Version::parse("9.0.0").unwrap();
        let result = runtime().block_on(client.check("stable", &installed, None));
        assert_eq!(result.err(), Some(OFFLINE));
    }
}
