locals {
  labels = {
    app         = var.service_name
    environment = var.environment
    managed_by  = "terraform"
  }

  github_repository = "${var.github_owner}/${var.github_repo}"

  required_services = toset([
    "artifactregistry.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "servicenetworking.googleapis.com",
    "serviceusage.googleapis.com",
    "sqladmin.googleapis.com",
  ])

  secret_ids = {
    database_url          = "${var.service_name}-database-url"
    judge0_api_key        = "${var.service_name}-judge0-api-key"
    groq_api_key          = "${var.service_name}-groq-api-key"
    access_session_secret = "${var.service_name}-access-session-secret"
    redis_url             = "${var.service_name}-redis-url"
    redis_ca_cert         = "${var.service_name}-redis-ca-cert"
    openai_api_key        = "${var.service_name}-openai-api-key"
    metrics_auth_token    = "${var.service_name}-metrics-auth-token"
  }

  database_url = "postgresql://${urlencode(var.database_user)}:${urlencode(random_password.database_password.result)}@${google_sql_database_instance.postgres.private_ip_address}:5432/${urlencode(var.database_name)}"

  # Outside /app, because a secret volume hides what is at its mount path.
  redis_ca_cert_dir  = "/secrets/redis-ca"
  redis_ca_cert_file = "redis_ca.pem"

  # Cloud SQL default max_connections by memory; tiers not listed have 100 or more.
  cloud_sql_default_max_connections = {
    "db-f1-micro" = 25
    "db-g1-small" = 50
  }
  # PostgreSQL default superuser_reserved_connections.
  superuser_reserved_connections = 3
  # The migrate and seed jobs each hold 1 connection.
  job_db_connections = 2
}
