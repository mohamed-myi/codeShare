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
    "redis.googleapis.com",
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
  }

  database_url = "postgresql://${urlencode(var.database_user)}:${urlencode(random_password.database_password.result)}@${google_sql_database_instance.postgres.private_ip_address}:5432/${urlencode(var.database_name)}"
  redis_url    = "redis://${google_redis_instance.cache.host}:${google_redis_instance.cache.port}"
}
