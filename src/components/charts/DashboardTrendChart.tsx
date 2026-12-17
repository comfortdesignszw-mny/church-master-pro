import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export interface DashboardIncomeChartDatum {
  name: string;
  amount: number;
}

export default function DashboardTrendChart({ data }: { data: DashboardIncomeChartDatum[] }) {
  return (
    <div className="h-48 md:h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 20, right: 10, left: 0, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
          <XAxis dataKey="name" stroke="#64748b" fontSize={9} tickLine={false} axisLine={false} fontWeight="bold" />
          <YAxis
            stroke="#64748b"
            fontSize={9}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value) => `$${value}`}
            width={40}
            fontWeight="bold"
          />
          <Tooltip
            cursor={{ fill: '#020617' }}
            contentStyle={{
              backgroundColor: '#0A0F1D',
              borderColor: '#1e293b',
              color: '#f8fafc',
              borderRadius: '0.5rem',
              fontSize: '12px',
            }}
            itemStyle={{ color: '#fbbf24', fontWeight: 'bold' }}
          />
          <Bar dataKey="amount" fill="#3b82f6" radius={[4, 4, 0, 0]} maxBarSize={50} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
