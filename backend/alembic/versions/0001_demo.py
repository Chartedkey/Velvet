import sqlalchemy as sa
from alembic import op

revision = "0001_demo"
down_revision = None
branch_labels = None
depends_on = None

TABLES = ("character", "versions", "messages", "memories", "media", "references", "jobs", "settings")


def upgrade():
    for name in TABLES:
        op.create_table(name, sa.Column("id", sa.String, primary_key=True), sa.Column("data", sa.JSON, nullable=False))


def downgrade():
    for name in reversed(TABLES):
        op.drop_table(name)
