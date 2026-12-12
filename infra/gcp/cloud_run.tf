resource "google_cloud_run_v2_service" "app" {
  count               = var.enable_cloud_run_service ? 1 : 0
  name                = var.service_name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL" # No load balancer. TRUSTED_PROXY_HOPS depends on this.
  deletion_protection = var.deletion_protection
  labels              = local.labels

  template {
    service_account                  = google_service_account.runtime.email
    timeout                          = "3600s" # Longest allowed, so a WebSocket stays open up to 1 hour.
    max_instance_request_concurrency = var.cloud_run_concurrency
    session_affinity                 = true # Best effort. Room state is shared in Redis, so a room works across instances.

    # Scales to zero when idle by default. Rooms stay in Redis, and server timers wait for the next instance.
    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    containers {
      image = var.container_image

      resources {
        limits = {
          cpu    = var.container_cpu
          memory = var.container_memory
        }
        # Request-based billing. Open WebSockets are active requests, so instances with connected users bill as active.
        # An instance with no requests gets no CPU, so its heartbeat lapses and the next join there reconnects once.
        cpu_idle          = true
        startup_cpu_boost = true
      }

      # Ready needs the database, Redis and a first heartbeat. A cold start takes traffic at the first probe that passes.
      # 40 x 3s keeps the 2 minute window and stays under the 4 minute start limit. The timeout must be shorter than the period.
      startup_probe {
        failure_threshold = 40
        period_seconds    = 3
        timeout_seconds   = 2
        http_get {
          path = "/api/ready"
          port = 8080
        }
      }

      liveness_probe {
        failure_threshold = 3
        period_seconds    = 30
        timeout_seconds   = 5
        http_get {
          path = "/api/live"
          port = 8080
        }
      }

      env {
        name  = "NODE_ENV"
        value = "production"
      }
      env {
        name  = "LOG_LEVEL"
        value = "info"
      }
      env {
        name  = "STATIC_ASSET_DIR"
        value = "/app/apps/client/dist"
      }
      env {
        name  = "ALLOWED_ORIGINS"
        value = join(",", var.allowed_origins)
      }
      env {
        name  = "JUDGE0_API_URL"
        value = var.judge0_api_url
      }
      env {
        name  = "JUDGE0_DAILY_LIMIT"
        value = tostring(var.judge0_daily_limit)
      }
      env {
        name  = "STATE_STORE"
        value = "redis"
      }
      # 1 fits direct run.app traffic: Google's front end appends the client IP as the last
      # X-Forwarded-For entry. Behind an external Application Load Balancer, set this to 2 and
      # change ingress to INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER in the same change. Otherwise a
      # caller can reach run.app directly and choose its own IP.
      # After the first deploy, log the raw header once to confirm the format.
      env {
        name  = "TRUSTED_PROXY_HOPS"
        value = "1"
      }
      env {
        name  = "PG_POOL_MAX"
        value = tostring(var.pg_pool_max)
      }
      env {
        name  = "APP_VERSION"
        value = var.app_version
      }
      env {
        name  = "ENABLE_PRIVATE_ACCESS"
        value = tostring(var.enable_private_access)
      }

      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["database_url"].secret_id
            version = "latest"
          }
        }
      }
      # The URL holds the password. The owner adds each version; see docs/development.md#external-redis.
      env {
        name = "REDIS_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["redis_url"].secret_id
            version = var.redis_url_secret_version
          }
        }
      }
      env {
        name = "JUDGE0_API_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["judge0_api_key"].secret_id
            version = var.judge0_api_key_secret_version
          }
        }
      }

      dynamic "env" {
        for_each = var.enable_groq_api_key_secret ? [1] : []
        content {
          name = "GROQ_API_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["groq_api_key"].secret_id
              version = var.groq_api_key_secret_version
            }
          }
        }
      }

      dynamic "env" {
        for_each = var.enable_private_access ? [1] : []
        content {
          name = "ACCESS_SESSION_SECRET"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["access_session_secret"].secret_id
              version = var.access_session_secret_version
            }
          }
        }
      }

      dynamic "env" {
        for_each = var.enable_openai_api_key_secret ? [1] : []
        content {
          name = "OPENAI_API_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["openai_api_key"].secret_id
              version = var.openai_api_key_secret_version
            }
          }
        }
      }

      dynamic "env" {
        for_each = var.enable_metrics_auth_token_secret ? [1] : []
        content {
          name = "METRICS_AUTH_TOKEN"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["metrics_auth_token"].secret_id
              version = var.metrics_auth_token_secret_version
            }
          }
        }
      }

      # Node reads this file once at start and trusts its CAs as well as the built-in ones.
      dynamic "env" {
        for_each = var.enable_redis_ca_cert_secret ? [1] : []
        content {
          name  = "NODE_EXTRA_CA_CERTS"
          value = "${local.redis_ca_cert_dir}/${local.redis_ca_cert_file}"
        }
      }

      dynamic "volume_mounts" {
        for_each = var.enable_redis_ca_cert_secret ? [1] : []
        content {
          name       = "redis-ca-cert"
          mount_path = local.redis_ca_cert_dir
        }
      }
    }

    dynamic "volumes" {
      for_each = var.enable_redis_ca_cert_secret ? [1] : []
      content {
        name = "redis-ca-cert"
        secret {
          secret = google_secret_manager_secret.app["redis_ca_cert"].secret_id
          items {
            version = var.redis_ca_cert_secret_version
            path    = local.redis_ca_cert_file
          }
        }
      }
    }

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY" # Only Cloud SQL goes through the VPC. Redis, Judge0 and LLM APIs are public, so they go out directly.
      network_interfaces {
        network    = google_compute_network.main.name
        subnetwork = google_compute_subnetwork.serverless.name
        tags       = [var.service_name]
      }
    }
  }

  traffic {
    type    = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST"
    percent = 100
  }

  lifecycle {
    precondition {
      # Old and new revisions overlap during a rollout.
      condition     = 2 * var.max_instances * var.pg_pool_max + local.job_db_connections <= lookup(local.cloud_sql_default_max_connections, var.cloud_sql_tier, 100) - local.superuser_reserved_connections
      error_message = "2 * max_instances * pg_pool_max plus the job connections must fit in the Cloud SQL tier's connections that aren't reserved for superusers."
    }
  }

  depends_on = [
    google_secret_manager_secret_version.database_url,
    google_secret_manager_secret_iam_member.runtime_accessor,
    google_artifact_registry_repository_iam_member.cloud_run_reader,
    google_project_iam_member.cloud_run_network_user,
  ]
}

resource "google_cloud_run_v2_job" "migrate" {
  count               = var.enable_cloud_run_service ? 1 : 0
  name                = "${var.service_name}-migrate"
  location            = var.region
  deletion_protection = var.deletion_protection
  labels              = local.labels

  template {
    template {
      service_account = google_service_account.runtime.email
      timeout         = "900s"
      max_retries     = 0

      containers {
        image   = var.container_image
        command = ["node"]
        args    = ["packages/db/dist/migrations/migrate.js"]

        env {
          name  = "NODE_ENV"
          value = "production"
        }
        env {
          name  = "PG_POOL_MAX"
          value = "1"
        }
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["database_url"].secret_id
              version = "latest"
            }
          }
        }
      }

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.main.name
          subnetwork = google_compute_subnetwork.serverless.name
          tags       = [var.service_name]
        }
      }
    }
  }

  depends_on = [
    google_secret_manager_secret_version.database_url,
    google_secret_manager_secret_iam_member.runtime_accessor,
    google_artifact_registry_repository_iam_member.cloud_run_reader,
    google_project_iam_member.cloud_run_network_user,
  ]
}

resource "google_cloud_run_v2_job" "seed" {
  count               = var.enable_cloud_run_service ? 1 : 0
  name                = "${var.service_name}-seed"
  location            = var.region
  deletion_protection = var.deletion_protection
  labels              = local.labels

  template {
    template {
      service_account = google_service_account.runtime.email
      timeout         = "900s"
      max_retries     = 0

      containers {
        image   = var.container_image
        command = ["node"]
        args    = ["packages/db/dist/seeds/seed.js"]

        env {
          name  = "NODE_ENV"
          value = "production"
        }
        env {
          name  = "PG_POOL_MAX"
          value = "1"
        }
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["database_url"].secret_id
              version = "latest"
            }
          }
        }
      }

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.main.name
          subnetwork = google_compute_subnetwork.serverless.name
          tags       = [var.service_name]
        }
      }
    }
  }

  depends_on = [
    google_secret_manager_secret_version.database_url,
    google_secret_manager_secret_iam_member.runtime_accessor,
    google_artifact_registry_repository_iam_member.cloud_run_reader,
    google_project_iam_member.cloud_run_network_user,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  count    = var.enable_cloud_run_service && var.allow_unauthenticated ? 1 : 0
  location = google_cloud_run_v2_service.app[0].location
  name     = google_cloud_run_v2_service.app[0].name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
